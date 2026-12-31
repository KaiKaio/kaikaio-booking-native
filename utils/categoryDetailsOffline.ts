import type { DailyBillGroup, SubItem } from '../components/BillGroupItem';
import type { AddBillParams, BillDetail } from '../types/bill';
import { addBill, updateBill, deleteBill } from '../services/bill';
import { formatBillDate } from './billListUtils';
import { mergePendingBillsIntoGroups, mergePendingUpdatesIntoGroups } from './listSummary';
import { getPendingBills } from './pendingBillQueue';
import { getActiveAccount } from './storage';
import { syncOfflineOps, getPendingOps } from './offlineOpLog';
import type {
  OfflineConflict,
  OfflineOp,
  OfflineSyncResult,
  PendingUpdateView,
} from './offlineOpLog';

export interface CategoryDetailsSyncInfo {
  result: OfflineSyncResult;
  addDataByLocalId: Map<string, BillDetail>;
  updateDataById: Map<number, BillDetail>;
  retryParamsByLocalId: Map<string, AddBillParams>;
  conflicts: OfflineConflict[];
}

/**
 * 分类明细页展示 overlay：按 List/useBillListData 的顺序叠加
 * pending delete / pending add（failed|syncing）/ pending update。
 */
export const buildCategoryDetailsUpdateGroups = (
  groups: DailyBillGroup[],
  pendingUpdates: PendingUpdateView[],
  pendingDeletes: Set<number>,
  pendingBills: SubItem[],
  currentDate: string,
  typeId: number,
  getCategoryIcon: (name: string) => string
): DailyBillGroup[] => {
  const withPendingBills = mergePendingBillsIntoGroups(
    groups,
    pendingBills,
    pendingDeletes,
    currentDate,
    'DESC',
    typeId,
    formatBillDate
  );
  return mergePendingUpdatesIntoGroups(
    withPendingBills,
    pendingUpdates,
    currentDate,
    typeId,
    formatBillDate,
    getCategoryIcon
  );
};

const mapPendingOpsToConflicts = (ops: OfflineOp[]): OfflineConflict[] =>
  ops
    .filter(op => op.status === 'conflict')
    .map(op => {
      const numericId = Number(op.entityId);
      const billId =
        op.payload?.billId ??
        (Number.isFinite(numericId) ? numericId : undefined);
      return {
        clientOpId: op.clientOpId,
        op: op.op,
        entityId: op.entityId,
        billId,
        current: op.conflictCurrent ?? null,
        payload: op.payload,
      };
    });

/**
 * 分类明细页离线队列回放（纯函数封装 syncOfflineOps，不依赖 React hook / 导航上下文）。
 * 返回结构与 usePendingBillQueue.performSyncOfflineOps 对齐，并附带当前待处理冲突。
 */
export async function performCategoryDetailsSync(
  accountOverride?: string,
  opFilter?: (op: OfflineOp) => boolean
): Promise<CategoryDetailsSyncInfo | null> {
  let account = accountOverride;
  if (!account) {
    account = (await getActiveAccount()) || undefined;
  }
  if (!account) return null;

  let pendingBills: SubItem[] = [];
  try {
    pendingBills = await getPendingBills(account);
  } catch (error) {
    console.error('Failed to read pending bills before sync', error);
  }
  const retryParamsByLocalId = new Map<string, AddBillParams>();
  pendingBills.forEach(bill => {
    if (bill.localId && bill.retryParams) {
      retryParamsByLocalId.set(bill.localId, bill.retryParams);
    }
  });

  const addDataByLocalId = new Map<string, BillDetail>();
  const updateDataById = new Map<number, BillDetail>();
  const deps = {
    addBill: async (p: any) => {
      const res = await addBill(p);
      if (res?.code === 200 && res.data) {
        const localId = res.data.client_local_id || p?.client_local_id;
        if (localId) {
          addDataByLocalId.set(localId, res.data);
        }
      }
      return res;
    },
    updateBill: async (p: any) => {
      const res = await updateBill(p);
      if (res?.code === 200 && res.data) {
        updateDataById.set(p.id ?? res.data.id, res.data);
      }
      return res;
    },
    deleteBill: (id: number, baseVersion?: number) =>
      deleteBill(id, {
        raw: true,
        ...(baseVersion !== undefined ? { baseVersion } : {}),
      }),
  };

  const result = await syncOfflineOps(account, deps, opFilter);

  let conflicts: OfflineConflict[] = [];
  try {
    const pendingOps = await getPendingOps(account);
    conflicts = mapPendingOpsToConflicts(pendingOps);
  } catch (error) {
    console.error('Failed to collect offline conflicts', error);
  }
  const seen = new Set(conflicts.map(c => c.clientOpId));
  result.conflicts.forEach(conflict => {
    if (!seen.has(conflict.clientOpId)) {
      seen.add(conflict.clientOpId);
      conflicts.push(conflict);
    }
  });

  return {
    result,
    addDataByLocalId,
    updateDataById,
    retryParamsByLocalId,
    conflicts,
  };
}
