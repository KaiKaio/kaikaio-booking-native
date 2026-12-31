import AsyncStorage from '@react-native-async-storage/async-storage';
import { isApiBusinessErrorCode } from '../request';
import {
  getOfflineOpsKey,
  getUserPendingBills,
  saveUserPendingBills,
} from './storage';
import { enqueueQueued, removePendingBill } from './pendingBillQueue';
import { extractConflictCurrent, normalizeConflictCurrent } from './billConflict';
import type { AddBillParams } from '../types/bill';

export { getOfflineOpsKey };

export type OfflineOpType = 'add' | 'update' | 'delete';
export type OfflineOpStatus = 'pending' | 'failed' | 'conflict';

export interface OfflineOpLogPayload {
  amount?: number;
  type_id?: number;
  type_name?: string;
  date?: number;
  pay_type?: number; // 1=支出, 2=收入
  remark?: string;
  client_local_id?: string;
  billId?: number; // update/delete 目标 server id
  book_id?: number;
}

export interface OfflineOp {
  op: OfflineOpType;
  clientOpId: string; // add 为 localId；update/delete 为 op_<ts>_<rand>
  entityId: string; // add 为 localId，update/delete 为 String(serverId)
  baseVersion?: number; // 乐观锁基准版本；旧数据缺省按 0 处理
  payload: OfflineOpLogPayload;
  retryParams?: AddBillParams; // add 专用，兼容旧 retryParams
  status: OfflineOpStatus;
  createdAt: number;
  localOnly?: boolean; // add 专用：本地乐观新增
  compensation?: boolean; // delete 专用：补偿删除（撤销已同步新增）
  conflictCurrent?: any; // 409 时服务端最新账单（或墓碑摘要）
  conflictAt?: number;
}

export interface OfflineConflict {
  clientOpId: string;
  op: OfflineOpType;
  entityId: string;
  billId?: number;
  current: any;
  payload?: OfflineOpLogPayload;
}

export interface OfflineSyncDeps {
  addBill: (p: any) => Promise<any>;
  updateBill: (p: any) => Promise<any>;
  deleteBill: (id: number, baseVersion?: number) => Promise<any>;
}

export interface OfflineSyncResult {
  syncedAdd: string[];
  syncedDelete: number[];
  syncedUpdate: number[];
  failed: string[];
  tombstonedAdd: string[];
  /** 回放前发现已被本地取消（cancelLocalAdd）而跳过的 add：不发网络请求，直接移除 add op 与 pending bill */
  skippedCancelledAdd: string[];
  conflicts: OfflineConflict[];
}

/**
 * 读出离线操作日志原始数组（不做排队，调用方需处于队列内）
 */
async function readRawOfflineOps(account: string): Promise<OfflineOp[]> {
  try {
    const raw = await AsyncStorage.getItem(getOfflineOpsKey(account));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineOp[]) : [];
  } catch (error) {
    console.error('Failed to load offline ops', error);
    return [];
  }
}

/**
 * 写入离线操作日志原始数组（不做排队，调用方需处于队列内）
 */
async function writeRawOfflineOps(account: string, ops: OfflineOp[]): Promise<void> {
  await AsyncStorage.setItem(getOfflineOpsKey(account), JSON.stringify(ops));
}

/**
 * 去掉 patch 中值为 undefined 的字段，避免覆盖已有字段
 */
function compactPatch(patch: OfflineOpLogPayload): OfflineOpLogPayload {
  const result: OfflineOpLogPayload = {};
  (Object.keys(patch) as (keyof OfflineOpLogPayload)[]).forEach(key => {
    const value = patch[key];
    if (value !== undefined) {
      (result as Record<string, any>)[key] = value;
    }
  });
  return result;
}

export function loadOfflineOps(account: string): Promise<OfflineOp[]> {
  return enqueueQueued(async () => readRawOfflineOps(account));
}

export function saveOfflineOps(account: string, ops: OfflineOp[]): Promise<void> {
  return enqueueQueued(async () => {
    await writeRawOfflineOps(account, ops);
  });
}

export function newOpId(prefix = 'op'): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

// 正在执行 add 网络请求的 localId 集合（key: `${account}:${localId}`）。
// 作用：cancelLocalAdd 与在途 add 并发时，阻止墓碑清理误删「稍后会拿到 serverId 并转补偿删除」的墓碑。
const inFlightAddIds = new Set<string>();

/**
 * 合并同一实体的离线操作：
 * - 同实体 update 合并 payload，保留原 clientOpId/createdAt
 * - delete 覆盖同实体未执行的 update，只保留 delete
 * - add(localOnly) 仅由 updatePendingOpPayload 更新 payload，不产生新 op
 */
export function mergeOpForEntity(
  existing: OfflineOp | undefined,
  incoming: OfflineOp
): OfflineOp {
  if (!existing) return incoming;

  if (incoming.op === 'delete') {
    if (existing.op === 'delete') {
      return {
        ...existing,
        payload: { ...existing.payload, ...incoming.payload },
        compensation: incoming.compensation ?? existing.compensation,
        status: incoming.status,
        baseVersion: incoming.baseVersion ?? existing.baseVersion ?? 0,
      };
    }
    return incoming;
  }

  // 已存在 delete：后续 update 不再生效，删除意图优先
  if (existing.op === 'delete') {
    return existing;
  }

  if (existing.op === 'update' && incoming.op === 'update') {
    const merged: OfflineOp = {
      ...existing,
      payload: { ...existing.payload, ...incoming.payload },
      status: incoming.status,
      baseVersion: incoming.baseVersion ?? existing.baseVersion ?? 0,
    };
    delete merged.conflictCurrent;
    delete merged.conflictAt;
    return merged;
  }

  if (existing.op === 'add' && existing.localOnly) {
    if (incoming.op === 'update') {
      const patch = compactPatch(incoming.payload);
      return {
        ...existing,
        payload: { ...existing.payload, ...patch },
        retryParams: existing.retryParams
          ? { ...existing.retryParams, ...patch }
          : existing.retryParams,
      };
    }
    return existing;
  }

  return incoming;
}

export function enqueueUpdateOp(
  account: string,
  input: {
    entityId: string;
    payload: OfflineOpLogPayload;
    baseVersion?: number;
  }
): Promise<OfflineOp> {
  return enqueueQueued(async () => {
    const ops = await readRawOfflineOps(account);
    const entityId = String(input.entityId);
    const existingIndex = ops.findIndex(item => item.entityId === entityId);
    const existing = existingIndex >= 0 ? ops[existingIndex] : undefined;

    const incoming: OfflineOp = {
      op: 'update',
      clientOpId: newOpId('op'),
      entityId,
      baseVersion: input.baseVersion ?? 0,
      payload: input.payload,
      status: 'pending',
      createdAt: Date.now(),
    };

    // 已存在删除意图时，不再追加 update
    if (existing && existing.op === 'delete') {
      return existing;
    }

    if (existing) {
      const merged = mergeOpForEntity(existing, incoming);
      const nextOps = ops.slice();
      nextOps[existingIndex] = merged;
      await writeRawOfflineOps(account, nextOps);
      return merged;
    }

    const nextOps = [...ops, incoming];
    await writeRawOfflineOps(account, nextOps);
    return incoming;
  });
}

export function enqueueDeleteOp(
  account: string,
  input: {
    entityId: string;
    billId?: number;
    compensation?: boolean;
    baseVersion?: number;
  }
): Promise<OfflineOp> {
  return enqueueQueued(async () => {
    const ops = await readRawOfflineOps(account);
    const entityId = String(input.entityId);
    const payload: OfflineOpLogPayload = {};

    if (input.billId !== undefined) {
      payload.billId = input.billId;
    }
    // 本地未同步新增的墓碑：记录 client_local_id，后续无法直接按数字 id 删除
    if (
      input.compensation &&
      input.billId === undefined &&
      !Number.isFinite(Number(entityId))
    ) {
      payload.client_local_id = entityId;
    }

    const existing = ops.find(item => item.entityId === entityId);
    // 删除会撤销同实体所有未执行的 update/add，只保留 delete
    const remaining = ops.filter(item => item.entityId !== entityId);

    if (existing && existing.op === 'delete') {
      const merged: OfflineOp = {
        ...existing,
        payload: { ...existing.payload, ...payload },
        status: 'pending',
        compensation: input.compensation ? true : existing.compensation,
        baseVersion: input.baseVersion ?? existing.baseVersion ?? 0,
      };
      await writeRawOfflineOps(
        account,
        [...remaining, merged].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
      );
      return merged;
    }

    const deleteOp: OfflineOp = {
      op: 'delete',
      clientOpId: newOpId('op'),
      entityId,
      baseVersion: input.baseVersion ?? 0,
      payload,
      status: 'pending',
      createdAt: Date.now(),
      ...(input.compensation ? { compensation: true } : {}),
    };
    await writeRawOfflineOps(
      account,
      [...remaining, deleteOp].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
    );
    return deleteOp;
  });
}

/**
 * 更新待同步 op 的 payload（本地未同步新增编辑走这里，不产生新的 update op）
 */
export function updatePendingOpPayload(
  account: string,
  entityId: string,
  patch: OfflineOpLogPayload
): Promise<void> {
  return enqueueQueued(async () => {
    const compacted = compactPatch(patch);
    const ops = await readRawOfflineOps(account);
    let opsChanged = false;
    const nextOps = ops.map(op => {
      if (
        op.entityId === entityId &&
        (op.op === 'add' || op.op === 'update')
      ) {
        opsChanged = true;
        return {
          ...op,
          payload: { ...op.payload, ...compacted },
          retryParams:
            op.op === 'add' && op.retryParams
              ? { ...op.retryParams, ...compacted }
              : op.retryParams,
        };
      }
      return op;
    });
    if (opsChanged) {
      await writeRawOfflineOps(account, nextOps);
    }

    let bills: any[] = [];
    try {
      bills = await getUserPendingBills(account);
    } catch (error) {
      console.error('Failed to load pending bills for payload update', error);
      return;
    }
    if (!Array.isArray(bills) || bills.length === 0) return;

    let billsChanged = false;
    const nextBills = bills.map(bill => {
      if (!bill || bill.localId !== entityId) return bill;
      billsChanged = true;
      const nextRetryParams = {
        ...(bill.retryParams || {}),
        ...compacted,
        client_local_id: bill.localId,
      };
      const nextPayType = compacted.pay_type !== undefined ? Number(compacted.pay_type) : Number(bill.payType);
      const parsedAmount =
        compacted.amount !== undefined
          ? Number(compacted.amount)
          : bill.rawAmount ?? Math.abs(bill.amount);
      const amountAbs = Number.isFinite(parsedAmount)
        ? parsedAmount
        : Math.abs(bill.rawAmount ?? bill.amount);
      return {
        ...bill,
        type: compacted.type_name ?? bill.type,
        typeId: compacted.type_id ?? bill.typeId,
        remark: compacted.remark ?? bill.remark,
        payType: String(nextPayType) as '1' | '2',
        rawAmount: amountAbs,
        amount: nextPayType === 1 ? -amountAbs : amountAbs,
        date: compacted.date !== undefined ? String(compacted.date) : bill.date,
        retryParams: nextRetryParams,
      };
    });
    if (billsChanged) {
      await saveUserPendingBills(account, nextBills);
    }
  });
}

export function removeOfflineOp(account: string, clientOpId: string): Promise<void> {
  return enqueueQueued(async () => {
    const ops = await readRawOfflineOps(account);
    const nextOps = ops.filter(op => op.clientOpId !== clientOpId);
    if (nextOps.length !== ops.length) {
      await writeRawOfflineOps(account, nextOps);
    }
  });
}

export function markOfflineOpStatus(
  account: string,
  clientOpId: string,
  status: OfflineOpStatus
): Promise<void> {
  return enqueueQueued(async () => {
    const ops = await readRawOfflineOps(account);
    let changed = false;
    const nextOps = ops.map(op => {
      if (op.clientOpId === clientOpId) {
        changed = true;
        return { ...op, status };
      }
      return op;
    });
    if (changed) {
      await writeRawOfflineOps(account, nextOps);
    }

    // add op 可能来自 pending_bills_user，同步状态需要回写 SubItem
    try {
      const bills = await getUserPendingBills(account);
      if (!Array.isArray(bills) || bills.length === 0) return;
      let billsChanged = false;
      const nextBills = bills.map(bill => {
        if (!bill || bill.localId !== clientOpId) return bill;
        billsChanged = true;
        return {
          ...bill,
          syncStatus: status === 'pending' ? 'syncing' : 'failed',
        };
      });
      if (billsChanged) {
        await saveUserPendingBills(account, nextBills);
      }
    } catch (error) {
      console.error('Failed to update pending bill status in op log', error);
    }
  });
}

export function markOfflineOpConflict(
  account: string,
  clientOpId: string,
  current: any
): Promise<void> {
  return enqueueQueued(async () => {
    const ops = await readRawOfflineOps(account);
    let changed = false;
    const nextOps = ops.map(op => {
      if (op.clientOpId === clientOpId) {
        changed = true;
        return {
          ...op,
          status: 'conflict' as const,
          conflictCurrent: current ?? null,
          conflictAt: Date.now(),
        };
      }
      return op;
    });
    if (changed) {
      await writeRawOfflineOps(account, nextOps);
    }
  });
}

export function resolveOfflineOpConflict(
  account: string,
  clientOpId: string,
  mode: 'server' | 'override'
): Promise<OfflineOp | null> {
  return enqueueQueued(async () => {
    const ops = await readRawOfflineOps(account);
    if (mode === 'server') {
      const nextOps = ops.filter(op => op.clientOpId !== clientOpId);
      if (nextOps.length !== ops.length) {
        await writeRawOfflineOps(account, nextOps);
      }
      return null;
    }

    const index = ops.findIndex(op => op.clientOpId === clientOpId);
    if (index < 0) return null;
    const existing = ops[index];
    const currentVersion = existing.conflictCurrent?.version;
    const resolved: OfflineOp = {
      ...existing,
      status: 'pending',
      baseVersion:
        typeof currentVersion === 'number' ? currentVersion : existing.baseVersion,
    };
    delete resolved.conflictCurrent;
    delete resolved.conflictAt;
    const nextOps = ops.slice();
    nextOps[index] = resolved;
    await writeRawOfflineOps(account, nextOps);
    return resolved;
  });
}

/**
 * 取消本地未同步新增：移除 add op/pending，并写入持久化 delete 墓碑
 */
export function cancelLocalAdd(account: string, localId: string): Promise<void> {
  return enqueueQueued(async () => {
    const ops = await readRawOfflineOps(account);
    const withoutAdd = ops.filter(
      op =>
        !(
          op.op === 'add' &&
          (op.entityId === localId || op.clientOpId === localId)
        )
    );

    const existingTombstoneIndex = withoutAdd.findIndex(
      op =>
        op.op === 'delete' &&
        (op.entityId === localId || op.payload?.client_local_id === localId)
    );

    let nextOps: OfflineOp[];
    if (existingTombstoneIndex >= 0) {
      nextOps = withoutAdd.slice();
      const existingTombstone = withoutAdd[existingTombstoneIndex];
      nextOps[existingTombstoneIndex] = {
        ...existingTombstone,
        payload: { ...existingTombstone.payload, client_local_id: localId },
        status: 'pending',
        compensation: true,
      };
    } else {
      nextOps = [
        ...withoutAdd,
        {
          op: 'delete',
          clientOpId: newOpId('op'),
          entityId: localId,
          baseVersion: 0,
          payload: { client_local_id: localId },
          status: 'pending',
          createdAt: Date.now(),
          compensation: true,
        },
      ];
    }
    await writeRawOfflineOps(account, nextOps);

    try {
      const bills = await getUserPendingBills(account);
      if (!Array.isArray(bills) || bills.length === 0) return;
      const nextBills = bills.filter(bill => bill?.localId !== localId);
      if (nextBills.length !== bills.length) {
        await saveUserPendingBills(account, nextBills);
      }
    } catch (error) {
      console.error('Failed to remove pending bill on cancel', error);
    }
  });
}

/** 离线队列历史数据兼容：pay_type/amount 可能以 string 持久化，回放前归一为 number */
export function normalizeOfflineBillPayload(payload: OfflineOpLogPayload): OfflineOpLogPayload {
  const out: OfflineOpLogPayload = { ...payload };
  if (out.pay_type !== undefined) out.pay_type = Number(out.pay_type);
  if (out.amount !== undefined) out.amount = Number(out.amount);
  return out;
}

export function legacyBillToAddOp(_account: string, bill: any): OfflineOp {
  return {
    op: 'add',
    clientOpId: bill.localId,
    entityId: bill.localId,
    baseVersion: 0,
    payload: { ...(bill.retryParams || {}), client_local_id: bill.localId },
    retryParams: bill.retryParams,
    status: bill.syncStatus === 'failed' ? 'failed' : 'pending',
    createdAt: 0,
    localOnly: String(bill.id).startsWith('-'),
  };
}

/**
 * 合并 pending_bills_user（旧版 SubItem 视为 legacy add op）与 offline_ops_user
 * 同一 entityId 以 op log 为准；只读合并，不写回 key
 */
async function getPendingOpsRaw(account: string): Promise<OfflineOp[]> {
  const rawOps = await readRawOfflineOps(account);
  const normalized: OfflineOp[] = [];
  rawOps.forEach(op => {
    const index = normalized.findIndex(item => item.entityId === op.entityId);
    if (index >= 0) {
      normalized[index] = mergeOpForEntity(normalized[index], op);
    } else {
      normalized.push(op);
    }
  });

  let bills: any[] = [];
  try {
    bills = await getUserPendingBills(account);
  } catch (error) {
    console.error('Failed to load pending bills for offline ops', error);
    bills = [];
  }

  const existingEntityIds = new Set(normalized.map(op => op.entityId));
  const legacyOps = (Array.isArray(bills) ? bills : [])
    .filter(bill => bill && bill.localId && !existingEntityIds.has(bill.localId))
    .map(bill => legacyBillToAddOp(account, bill));

  return [...normalized, ...legacyOps].sort(
    (a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0)
  );
}

export function getPendingOps(account: string): Promise<OfflineOp[]> {
  return enqueueQueued(async () => {
    try {
      return await getPendingOpsRaw(account);
    } catch (error) {
      console.error('Failed to get pending offline ops', error);
      return [];
    }
  });
}

export function getPendingDeletes(account: string): Promise<Set<number>> {
  return enqueueQueued(async () => {
    const deletes = new Set<number>();
    try {
      const ops = await readRawOfflineOps(account);
      ops.forEach(op => {
        if (op.op !== 'delete') return;
        const id = op.payload?.billId ?? Number(op.entityId);
        if (Number.isFinite(id) && id > 0) {
          deletes.add(id);
        }
      });
    } catch (error) {
      console.error('Failed to get pending deletes', error);
    }
    return deletes;
  });
}

export interface PendingUpdateView {
  billId: number;
  payload: OfflineOpLogPayload;
}

export function getPendingUpdates(account: string): Promise<PendingUpdateView[]> {
  return enqueueQueued(async () => {
    try {
      const ops = await readRawOfflineOps(account);
      const byBillId = new Map<number, OfflineOp>();
      ops.forEach(op => {
        if (op.op !== 'update') return;
        const billId = op.payload?.billId ?? Number(op.entityId);
        if (!Number.isFinite(billId) || billId <= 0) return;
        const existing = byBillId.get(billId);
        if (!existing || (op.createdAt ?? 0) >= (existing.createdAt ?? 0)) {
          byBillId.set(billId, op);
        }
      });
      return Array.from(byBillId.values())
        .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
        .map(op => ({
          billId: op.payload?.billId ?? Number(op.entityId),
          payload: normalizeOfflineBillPayload(op.payload ?? {}),
        }));
    } catch (error) {
      console.error('Failed to get pending updates', error);
      return [];
    }
  });
}

export function isCancelled(account: string, localId: string): Promise<boolean> {
  return enqueueQueued(async () => {
    try {
      const ops = await readRawOfflineOps(account);
      return ops.some(
        op =>
          op.op === 'delete' &&
          (op.entityId === localId || op.payload?.client_local_id === localId)
      );
    } catch (error) {
      console.error('Failed to check cancelled local bill', error);
      return false;
    }
  });
}

/**
 * 判断是否为「撤销本地未同步新增」产生的无 billId 墓碑：
 * 本地 add 的 entityId/clientOpId 均为 localId（形如 local_<ts>_<rand>，非纯数字），
 * 服务端真实删除的 entityId 是数字 serverId，因此该形状可安全区分。
 */
export function isCancelledAddTombstone(op: OfflineOp): boolean {
  return (
    op.op === 'delete' &&
    !op.payload?.billId &&
    !Number.isFinite(Number(op.entityId))
  );
}

/**
 * 清理已失效的取消墓碑：
 * 对应 add op 已不存在，且该 localId 无其他 delete op（含带 billId 的补偿删除），
 * 且不在途（add 网络请求未结束）时，该墓碑已无拦截作用，安全移除。
 * 必须在 enqueueQueued 之外被调用（内部走队列，避免重入）。
 */
export async function cancelAndCleanupCancelledAddTombstones(
  account: string
): Promise<void> {
  await enqueueQueued(async () => {
    const ops = await readRawOfflineOps(account);
    const remaining: OfflineOp[] = [];
    let removed = 0;
    for (const op of ops) {
      if (
        isCancelledAddTombstone(op) &&
        !ops.some(
          other =>
            other !== op &&
            other.entityId === op.entityId &&
            (other.op === 'add' || other.op === 'delete')
        ) &&
        !inFlightAddIds.has(`${account}:${op.entityId}`)
      ) {
        removed++;
        continue;
      }
      remaining.push(op);
    }
    if (removed > 0) {
      await writeRawOfflineOps(account, remaining);
    }
  });
}

export function applyDeleteFilter<T extends { id: number }>(
  items: T[],
  pendingDeletes: Set<number>
): T[] {
  if (!pendingDeletes || pendingDeletes.size === 0) return items;
  return items.filter(item => !pendingDeletes.has(item.id));
}

export function isDeleteIdempotentSuccess(
  res: { code?: number; msg?: string } | undefined
): boolean {
  if (!res) return false;
  if (res.code === 200) return true;
  if (res.code === 404) return true; // 服务端记录已不存在（跨端已删/物理清理），视为幂等成功
  const msg = typeof res.msg === 'string' ? res.msg : '';
  return /不存在|未找到|已删除|404|not\s*found/i.test(msg);
}

/**
 * 统一回放离线操作队列；不直接 setState，UI 更新由调用方根据返回值处理
 */
export async function syncOfflineOps(
  account: string,
  deps: OfflineSyncDeps,
  opFilter?: (op: OfflineOp) => boolean
): Promise<OfflineSyncResult> {
  const result: OfflineSyncResult = {
    syncedAdd: [],
    syncedDelete: [],
    syncedUpdate: [],
    failed: [],
    tombstonedAdd: [],
    skippedCancelledAdd: [],
    conflicts: [],
  };

  let ops: OfflineOp[] = [];
  try {
    ops = await getPendingOps(account);
  } catch (error) {
    console.error('Failed to load offline ops for sync', error);
    return result;
  }
  ops = ops.filter(op => op.status !== 'conflict');
  if (opFilter) {
    ops = ops.filter(opFilter);
  }

  const handleAddTombstone = async (clientOpId: string, checkCancelled = false) => {
    if (checkCancelled && (await isCancelled(account, clientOpId))) {
      await removeOfflineOp(account, clientOpId);
      try {
        await removePendingBill(account, clientOpId);
      } catch (error) {
        console.error('Failed to remove tombstoned pending bill', error);
      }
      result.skippedCancelledAdd.push(clientOpId);
      return;
    }
    await removeOfflineOp(account, clientOpId);
    try {
      await removePendingBill(account, clientOpId);
    } catch (error) {
      console.error('Failed to remove tombstoned pending bill', error);
    }
    result.tombstonedAdd.push(clientOpId);
    console.warn(`Offline add hit tombstone (409), removed op: ${clientOpId}`);
  };

  for (const op of ops) {
    try {
      await markOfflineOpStatus(account, op.clientOpId, 'pending');

      if (op.op === 'add') {
        const inKey = `${account}:${op.clientOpId}`;
        inFlightAddIds.add(inKey);
        try {
          if (await isCancelled(account, op.clientOpId)) {
            await removeOfflineOp(account, op.clientOpId);
            try {
              await removePendingBill(account, op.clientOpId);
            } catch (error) {
              console.error('Failed to remove cancelled pending bill', error);
            }
            result.skippedCancelledAdd.push(op.clientOpId);
            continue;
          }
          try {
            const params = normalizeOfflineBillPayload(op.retryParams ?? op.payload);
            const res = await deps.addBill(params);
            if (res && res.code === 409) {
              await handleAddTombstone(op.clientOpId, true);
            } else if (res && res.code === 200) {
              const newServerId = res.data?.id ?? res.data?._id;
              if (await isCancelled(account, op.clientOpId)) {
                await enqueueDeleteOp(account, {
                  entityId: String(newServerId),
                  billId: newServerId,
                  compensation: true,
                });
                result.skippedCancelledAdd.push(op.clientOpId);
                continue;
              }
              await removeOfflineOp(account, op.clientOpId);
              try {
                await removePendingBill(account, op.clientOpId);
              } catch (error) {
                console.error('Failed to remove synced pending bill', error);
              }
              result.syncedAdd.push(op.clientOpId);
            } else {
              await markOfflineOpStatus(account, op.clientOpId, 'failed');
              result.failed.push(op.clientOpId);
            }
          } catch (error) {
            if (isApiBusinessErrorCode(error, 409)) {
              await handleAddTombstone(op.clientOpId, true);
            } else {
              console.error('Offline add sync failed', op.clientOpId, error);
              await markOfflineOpStatus(account, op.clientOpId, 'failed');
              result.failed.push(op.clientOpId);
            }
          }
        } finally {
          inFlightAddIds.delete(inKey);
        }
        continue;
      }

      if (op.op === 'update') {
        const billId = op.payload.billId ?? Number(op.entityId);
        try {
          const res = await deps.updateBill({
            ...normalizeOfflineBillPayload(op.payload),
            id: billId,
            base_version: op.baseVersion ?? 0,
          });
          if (res?.code === 409) {
            const current = normalizeConflictCurrent(res.data);
            await markOfflineOpConflict(account, op.clientOpId, current);
            result.conflicts.push({
              clientOpId: op.clientOpId,
              op: 'update',
              entityId: op.entityId,
              billId,
              current,
              payload: op.payload,
            });
          } else if (res && res.code === 200) {
            await removeOfflineOp(account, op.clientOpId);
            result.syncedUpdate.push(billId);
          } else {
            await markOfflineOpStatus(account, op.clientOpId, 'failed');
            result.failed.push(op.clientOpId);
          }
        } catch (error) {
          if (isApiBusinessErrorCode(error, 409)) {
            const current = extractConflictCurrent(error);
            await markOfflineOpConflict(account, op.clientOpId, current);
            result.conflicts.push({
              clientOpId: op.clientOpId,
              op: 'update',
              entityId: op.entityId,
              billId,
              current,
              payload: op.payload,
            });
          } else {
            console.error('Offline update sync failed', op.clientOpId, error);
            await markOfflineOpStatus(account, op.clientOpId, 'failed');
            result.failed.push(op.clientOpId);
          }
        }
        continue;
      }

      if (op.op === 'delete') {
        const billId = op.payload.billId ?? Number(op.entityId);
        // 本地墓碑（无 serverId）只用于拦截回写，不发送删除请求
        if (!Number.isFinite(billId) || billId <= 0) {
          continue;
        }
        try {
          const res = await deps.deleteBill(billId, op.baseVersion ?? 0);
          if (res?.code === 409) {
            const current = normalizeConflictCurrent(res.data);
            await markOfflineOpConflict(account, op.clientOpId, current);
            result.conflicts.push({
              clientOpId: op.clientOpId,
              op: 'delete',
              entityId: op.entityId,
              billId,
              current,
              payload: op.payload,
            });
          } else if (isDeleteIdempotentSuccess(res)) {
            await removeOfflineOp(account, op.clientOpId);
            result.syncedDelete.push(billId);
          } else {
            await markOfflineOpStatus(account, op.clientOpId, 'failed');
            result.failed.push(op.clientOpId);
          }
        } catch (error) {
          if (isApiBusinessErrorCode(error, 409)) {
            const current = extractConflictCurrent(error);
            await markOfflineOpConflict(account, op.clientOpId, current);
            result.conflicts.push({
              clientOpId: op.clientOpId,
              op: 'delete',
              entityId: op.entityId,
              billId,
              current,
              payload: op.payload,
            });
          } else if (isApiBusinessErrorCode(error, 404)) {
            // 服务端 404 = 记录已不存在，删除目标已达成，视为幂等成功
            await removeOfflineOp(account, op.clientOpId);
            result.syncedDelete.push(billId);
          } else {
            console.error('Offline delete sync failed', op.clientOpId, error);
            await markOfflineOpStatus(account, op.clientOpId, 'failed');
            result.failed.push(op.clientOpId);
          }
        }
      }
    } catch (error) {
      console.error('Offline op sync error', op.clientOpId, error);
      result.failed.push(op.clientOpId);
    }
  }

  await cancelAndCleanupCancelledAddTombstones(account);

  return result;
}
