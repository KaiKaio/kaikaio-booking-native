import AsyncStorage from '@react-native-async-storage/async-storage';
import request from '../request';
import type { RecurringBill } from './recurringBills';
import type { BillTemplate } from './billTemplates';
import type { ReminderSettings } from './reminderSettings';

// ===== 本地配置云端同步（周期账单 / 快捷模板 / 提醒设置） =====
//
// 协议（详见 BACKEND_API_P3.md 第 3 节）：
// - 类型化 KV：(type, id) 为键，payload 透传 JSON
// - 冲突解决：updatedAt 最后写入优先（LWW），客户端侧用本地 meta 记录每条配置的 updatedAt
// - 删除：软删标记（deleted: true），多端同步后由本地移除
// - 增量游标 since：服务端单调自增 rev（取上次 pull 响应 data.cursor）；
//   push 响应 cursor 不作为本地 pull 游标；
//   serverTime（毫秒时间戳）已废弃，仅为兼容保留，禁止用作同步位点

export type SyncConfigType = 'recurring_bill' | 'bill_template' | 'reminder_settings';

export const SYNC_CONFIG_TYPES: SyncConfigType[] = [
  'recurring_bill',
  'bill_template',
  'reminder_settings',
];

// 单批推送条数上限。服务端 src/controller/sync.ts MAX_PUSH_ITEMS = 100，留余量。
export const PUSH_BATCH_SIZE = 80;

export interface SyncItem {
  type: SyncConfigType;
  id: string;
  payload?: RecurringBill | BillTemplate | ReminderSettings | Record<string, unknown>;
  deleted: boolean;
  updatedAt: number;
}

interface PullResponseData {
  cursor?: number;
  /** 已废弃，仅为兼容保留，禁止用作同步位点 */
  serverTime: number;
  items: SyncItem[];
}

export interface PushResultItem {
  type: SyncConfigType;
  id: string;
  accepted: boolean;
  updatedAt: number;
}

interface PushResponseData {
  cursor?: number;
  /** 已废弃，仅为兼容保留，禁止用作同步位点 */
  serverTime: number;
  results: PushResultItem[];
}

interface SyncResponse<T> {
  code: number;
  msg: string;
  data: T;
}

// ===== 接口 =====

export async function pullConfigs(since?: number): Promise<PullResponseData | null> {
  try {
    const res: SyncResponse<PullResponseData> = await request('/api/sync/pull', {
      method: 'POST',
      body: JSON.stringify({ ...(since ? { since } : {}) }),
      timeout: 10000,
      raw: true,
    });
    if (res?.code !== 200) return null;
    return res.data ?? null;
  } catch (error) {
    console.error('pullConfigs failed', error);
    return null;
  }
}

export async function pushConfigs(items: SyncItem[]): Promise<PushResponseData | null> {
  if (items.length === 0) return { serverTime: 0, results: [] };
  try {
    const res: SyncResponse<PushResponseData> = await request('/api/sync/push', {
      method: 'POST',
      body: JSON.stringify({ items }),
      timeout: 10000,
      raw: true,
    });
    if (res?.code !== 200) return null;
    return res.data ?? null;
  } catch (error) {
    console.error('pushConfigs failed', error);
    return null;
  }
}

/**
 * 将待推送条目按固定大小切分（保持原顺序）。
 * size 为 undefined / 非有限 / ≤0 时回退 PUSH_BATCH_SIZE；空数组返回 []。
 */
export function chunkSyncItems(items: SyncItem[], size?: number): SyncItem[][] {
  const resolved =
    typeof size === 'number' && Number.isFinite(size) && size > 0
      ? Math.floor(size)
      : PUSH_BATCH_SIZE;
  const batchSize = resolved > 0 ? resolved : PUSH_BATCH_SIZE;
  const batches: SyncItem[][] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    batches.push(items.slice(i, i + batchSize));
  }
  return batches;
}

// ===== 本地同步状态（key 带 account 前缀） =====

const SYNC_SINCE_PREFIX = 'config_sync_since_user';
const SYNC_META_PREFIX = 'config_sync_meta_user';
const SYNC_TOMBSTONE_PREFIX = 'config_sync_tombstones_user';
const SYNC_DIRTY_PREFIX = 'config_sync_dirty_user';
const SYNC_DIRTY_VERSION_PREFIX = 'config_sync_dirty_ver_user';

export const getConfigSyncSinceKey = (account: string) => `${SYNC_SINCE_PREFIX}:${account}`;
export const getConfigSyncMetaKey = (account: string) => `${SYNC_META_PREFIX}:${account}`;
export const getConfigSyncTombstoneKey = (account: string) =>
  `${SYNC_TOMBSTONE_PREFIX}:${account}`;
export const getConfigSyncDirtyKey = (account: string) => `${SYNC_DIRTY_PREFIX}:${account}`;
export const getConfigSyncDirtyVersionKey = (account: string) =>
  `${SYNC_DIRTY_VERSION_PREFIX}:${account}`;

export const getSyncItemKey = (type: SyncConfigType, id: string) => `${type}:${id}`;

// 每条配置的 updatedAt（拉取/推送成功时记录服务端值，本地变更时记录本地时间）
export type SyncMetaMap = Record<string, number>;

export interface SyncTombstone {
  type: SyncConfigType;
  id: string;
  updatedAt: number;
}

/**
 * 清洗本地同步游标：存量设备存储里可能存有旧版本写入的毫秒时间戳污染游标。
 * 毫秒时间戳约为 1e12+ 量级，而服务端 rev 是小自增整数（不会超过 1e11），
 * 无法区分时一律归零做全量拉取。
 */
export function sanitizeSyncSince(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  if (value >= 1e11) return 0;
  return value;
}

/**
 * 推进同步游标（单调不回退）：仅当 candidate 为有限且大于 0 的数值时采纳。
 */
export function advanceSyncCursor(current: number, candidate?: number): number {
  const next =
    typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0
      ? candidate
      : 0;
  return Math.max(current >= 0 ? current : 0, next);
}

/**
 * 读取本地同步游标（服务端 rev）。
 * 自愈逻辑：读到被旧版毫秒时间戳或非法值污染的游标时，sanitizeSyncSince 自动按 0（全量）处理。
 */
export async function loadSyncSince(account: string): Promise<number> {
  try {
    const raw = await AsyncStorage.getItem(getConfigSyncSinceKey(account));
    return sanitizeSyncSince(raw ? parseInt(raw, 10) || 0 : 0);
  } catch (error) {
    return 0;
  }
}

export async function saveSyncSince(account: string, since: number): Promise<void> {
  await AsyncStorage.setItem(getConfigSyncSinceKey(account), String(since));
}

export async function loadSyncMeta(account: string): Promise<SyncMetaMap> {
  try {
    const raw = await AsyncStorage.getItem(getConfigSyncMetaKey(account));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (error) {
    return {};
  }
}

export async function saveSyncMeta(account: string, meta: SyncMetaMap): Promise<void> {
  await AsyncStorage.setItem(getConfigSyncMetaKey(account), JSON.stringify(meta));
}

export async function loadTombstones(account: string): Promise<SyncTombstone[]> {
  try {
    const raw = await AsyncStorage.getItem(getConfigSyncTombstoneKey(account));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
}

export async function saveTombstones(account: string, tombstones: SyncTombstone[]): Promise<void> {
  // 软删记录上限保护，防止无限增长
  await AsyncStorage.setItem(
    getConfigSyncTombstoneKey(account),
    JSON.stringify(tombstones.slice(0, 200))
  );
}

export async function isSyncDirty(account: string): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(getConfigSyncDirtyKey(account));
    return raw === 'true';
  } catch (error) {
    return false;
  }
}

export async function setSyncDirty(account: string, dirty: boolean): Promise<void> {
  await AsyncStorage.setItem(getConfigSyncDirtyKey(account), String(dirty));
}

export async function getSyncDirtyVersion(account: string): Promise<number> {
  try {
    const raw = await AsyncStorage.getItem(getConfigSyncDirtyVersionKey(account));
    if (!raw) return 0;
    const parsed = parseInt(raw, 10);
    return Number.isNaN(parsed) ? 0 : parsed;
  } catch (error) {
    return 0;
  }
}

export async function bumpSyncDirtyVersion(account: string): Promise<number> {
  const current = await getSyncDirtyVersion(account);
  const next = current + 1;
  await AsyncStorage.setItem(getConfigSyncDirtyVersionKey(account), String(next));
  return next;
}

// ===== 分批推送编排 =====

export interface PushBatchRunOptions {
  account: string;
  items: SyncItem[];
  meta: SyncMetaMap; // 推送开始的 meta 快照（函数内部拷贝，不得 mutate 入参对象）
  versionBefore: number; // push 前 getSyncDirtyVersion 的值
  cursorBefore: number; // push 开始前的 pull 游标（结果原样返回，不推进）
}

export interface PushBatchRunResult {
  ok: boolean; // 所有批次成功，或空 items 无需推送
  results: PushResultItem[]; // 成功批次的 results 按推送顺序聚合（含 accepted:false 项）
  cursor: number; // pull 游标（保持 cursorBefore 不变，push 不推进 pull 游标）
  needResync: boolean; // push 期间本地版本变化，需立即补推
  meta: SyncMetaMap; // 已合并全部 accepted 条目的 meta
}

/**
 * 串行分批推送待同步条目：每批成功后立即持久化 meta、清理本批 accepted 的墓碑。
 * push 不推进 pull 游标（pull 游标只由 pull 响应 cursor 推进）：不采纳 push 响应 cursor，
 * 也不写 saveSyncSince，返回的 cursor 恒等于 cursorBefore。
 * 任一批失败则停止（保留 dirty，不回滚已成功批次，LWW 幂等重试自然收敛）；
 * push 期间本地版本变化则停止剩余批次并标记 needResync。
 */
export async function runPushBatches(opts: PushBatchRunOptions): Promise<PushBatchRunResult> {
  const nextMeta: SyncMetaMap = { ...opts.meta };
  const cursor = opts.cursorBefore;
  const results: PushResultItem[] = [];
  try {
    const batches = chunkSyncItems(opts.items);
    // 空 items 视为无需推送的成功（零请求，不动 dirty/游标存储）
    if (batches.length === 0) {
      return { ok: true, results: [], cursor, needResync: false, meta: nextMeta };
    }

    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      const batchIndex = i + 1;
      const resp = await pushConfigs(batch);
      if (resp === null) {
        console.warn(
          `[configSync] push batch ${batchIndex}/${batches.length} failed (size=${batch.length})，保留 dirty 待重试`
        );
        return { ok: false, results, cursor, needResync: false, meta: nextMeta };
      }

      // 本批中为删除项的键集合；仅清理本批 accepted 的墓碑
      const batchDeletedKeys = new Set(
        batch.filter(b => b.deleted).map(b => getSyncItemKey(b.type, b.id))
      );
      const batchResults = resp.results || [];
      for (const result of batchResults) {
        if (result.accepted) {
          nextMeta[getSyncItemKey(result.type, result.id)] = result.updatedAt;
        }
      }
      // 每批持久化一次，防中途进程被杀丢失进度
      await saveSyncMeta(opts.account, nextMeta);

      // tombstones 只移除本批 push 中已 accepted 的删除条目，
      // 保留被拒绝的（下次重试）以及 push 期间新产生的墓碑。
      const acceptedDeletedKeys = new Set<string>();
      for (const result of batchResults) {
        if (!result.accepted) continue;
        const key = getSyncItemKey(result.type, result.id);
        if (batchDeletedKeys.has(key)) {
          acceptedDeletedKeys.add(key);
        }
      }
      if (acceptedDeletedKeys.size > 0) {
        const currentTombstones = await loadTombstones(opts.account);
        const remainingTombstones = currentTombstones.filter(
          tombstone => !acceptedDeletedKeys.has(getSyncItemKey(tombstone.type, tombstone.id))
        );
        if (remainingTombstones.length !== currentTombstones.length) {
          await saveTombstones(opts.account, remainingTombstones);
        }
      }

      results.push(...batchResults);

      // 版本变化说明 push 期间又有新变更（markConfigChanged 已置脏），
      // 停止剩余批次并保留 dirty，由外层立即补推。
      if ((await getSyncDirtyVersion(opts.account)) !== opts.versionBefore) {
        return { ok: true, results, cursor, needResync: true, meta: nextMeta };
      }
    }

    // 版本未变说明本次 push 覆盖了全部本地变更；版本变化说明 push 期间又有新变更，
    // 必须保留 dirty，由外层立即补推。
    const versionAfter = await getSyncDirtyVersion(opts.account);
    const needResync = versionAfter !== opts.versionBefore;
    if (!needResync) {
      await setSyncDirty(opts.account, false);
    }
    return { ok: true, results, cursor, needResync, meta: nextMeta };
  } catch (error) {
    console.error('[configSync] runPushBatches error', error);
    return { ok: false, results, cursor, needResync: false, meta: nextMeta };
  }
}

// ===== 变更总线：配置发生变更时通知同步 Hook =====

type Listener = () => void;
const dirtyListeners: Set<Listener> = new Set();

export const configDirtyBus = {
  subscribe(listener: Listener): () => void {
    dirtyListeners.add(listener);
    return () => {
      dirtyListeners.delete(listener);
    };
  },
  notify(): void {
    dirtyListeners.forEach(listener => {
      try {
        listener();
      } catch (error) {
        console.error('configDirtyBus listener error', error);
      }
    });
  },
};

/**
 * 本地新增/修改某条配置后调用：记录本地 updatedAt、置脏并触发同步。
 * 由 services/recurringBills、billTemplates、reminderSettings 的写操作调用。
 */
export async function markConfigChanged(
  account: string,
  type: SyncConfigType,
  id: string
): Promise<void> {
  try {
    const meta = await loadSyncMeta(account);
    meta[getSyncItemKey(type, id)] = Date.now();
    await saveSyncMeta(account, meta);
    await setSyncDirty(account, true);
    await bumpSyncDirtyVersion(account);
  } catch (error) {
    console.error('markConfigChanged failed', error);
  }
  configDirtyBus.notify();
}

/**
 * 本地删除某条配置后调用：生成软删墓碑（推送 deleted:true 供其他设备同步删除）。
 */
export async function markConfigRemoved(
  account: string,
  type: SyncConfigType,
  id: string
): Promise<void> {
  try {
    const [meta, tombstones] = await Promise.all([
      loadSyncMeta(account),
      loadTombstones(account),
    ]);
    delete meta[getSyncItemKey(type, id)];
    await saveSyncMeta(account, meta);
    await saveTombstones(account, [
      ...tombstones.filter(t => !(t.type === type && t.id === id)),
      { type, id, updatedAt: Date.now() },
    ]);
    await setSyncDirty(account, true);
    await bumpSyncDirtyVersion(account);
  } catch (error) {
    console.error('markConfigRemoved failed', error);
  }
  configDirtyBus.notify();
}

// ===== 合并逻辑（纯函数，便于单测） =====

export interface MergeResult<T> {
  list: T[];
  // 本次被应用的远端条目（用于更新 meta）
  applied: { key: string; updatedAt: number }[];
  changed: boolean;
}

/**
 * 将拉取到的同步条目合并进本地列表（LWW）：
 * - 本地 meta 中的 updatedAt 更新（说明本地在拉取之后又改过）→ 跳过，保留本地版本
 * - deleted 条目 → 从本地移除
 * - 其余 → upsert payload
 */
export function mergeSyncItems<T extends { id: string }>(
  type: SyncConfigType,
  local: T[],
  items: SyncItem[],
  meta: SyncMetaMap
): MergeResult<T> {
  const typed = items.filter(item => item.type === type);
  if (typed.length === 0) {
    return { list: local, applied: [], changed: false };
  }

  const list = [...local];
  const applied: { key: string; updatedAt: number }[] = [];
  let changed = false;

  for (const item of typed) {
    const key = getSyncItemKey(type, item.id);
    const localUpdatedAt = meta[key];
    if (localUpdatedAt !== undefined && localUpdatedAt > item.updatedAt) {
      // 本地版本更新，跳过远端旧版本（本地会在推送时被采纳）
      continue;
    }

    const index = list.findIndex(entry => entry.id === item.id);
    if (item.deleted) {
      if (index >= 0) {
        list.splice(index, 1);
        changed = true;
      }
    } else {
      const payload = item.payload as T;
      if (index >= 0) {
        // 远端版本与本地完全一致（updatedAt 相同且内容相同）：跳过，
        // 避免重复 pull 时无意义的整表重写
        if (
          localUpdatedAt === item.updatedAt &&
          JSON.stringify(list[index]) === JSON.stringify(payload)
        ) {
          continue;
        }
        list[index] = payload;
      } else {
        list.unshift(payload);
      }
      changed = true;
    }
    applied.push({ key, updatedAt: item.updatedAt });
  }

  return { list, applied, changed };
}

/**
 * 从拉取结果中取提醒设置（单例，id 固定 'default'）：
 * 返回 [是否有远端变更, 应落盘的设置或 null（null 表示被远端删除，应重置默认）]
 */
export function pickReminderSettingsItem(
  items: SyncItem[],
  meta: SyncMetaMap
): { applied: boolean; deleted: boolean; payload: ReminderSettings | null; updatedAt: number } | null {
  const typed = items
    .filter(item => item.type === 'reminder_settings')
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const latest = typed[0];
  if (!latest) return null;

  const key = getSyncItemKey('reminder_settings', latest.id);
  const localUpdatedAt = meta[key];
  if (localUpdatedAt !== undefined && localUpdatedAt > latest.updatedAt) {
    return null;
  }

  return {
    applied: true,
    deleted: latest.deleted,
    payload: latest.deleted ? null : (latest.payload as ReminderSettings),
    updatedAt: latest.updatedAt,
  };
}
