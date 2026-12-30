import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import type { DailyBillGroup, SubItem } from '../components/BillGroupItem';
import type { AddBillParams, BillDetail } from '../types/bill';
import { addBill, updateBill, deleteBill } from '../services/bill';
import { getActiveAccount } from '../utils/storage';
import { getPendingBills } from '../utils/pendingBillQueue';
import {
  syncOfflineOps,
  enqueueDeleteOp,
  isCancelled,
  cancelLocalAdd,
  getPendingOps,
} from '../utils/offlineOpLog';
import type { OfflineConflict, OfflineOp } from '../utils/offlineOpLog';
import { runPostBillEffects, PostBillInfo } from '../services/postBillEffects';
import { traceAsync } from '../utils/perfTracing';
import { buildSubItemFromServer } from '../utils/billListUtils';

/**
 * 纯函数：syncedAdd 的 server 数据中，哪些 localId 在响应返回后已被本地取消 → 应 enqueue 补偿删除。
 * 抽出为纯函数便于单测，不依赖任何 hook/React。
 */
export function cancelledSyncedAddDeletes(
  syncedAdd: string[],
  addDataByLocalId: Map<string, { id: number }>,
  isCancelledNow: (localId: string) => boolean
): Map<string, number> {
  const out = new Map<string, number>();
  syncedAdd.forEach(localId => {
    if (!isCancelledNow(localId)) return;
    const serverId = addDataByLocalId.get(localId)?.id;
    if (typeof serverId === 'number' && serverId > 0) {
      out.set(localId, serverId);
    }
  });
  return out;
}

type SyncStatus = 'syncing' | 'synced' | 'failed';

type UsePendingBillQueueParams = {
  currentDate: string;
  getCategoryIcon: (name: string) => string;
  showToast: (message: string) => void;
  dataRef: { current: DailyBillGroup[] };
  loadingRef: { current: boolean };
  needsRefetchRef: { current: boolean };
  fetchBills: (isPullRefresh?: boolean) => Promise<void>;
  setData: Dispatch<SetStateAction<DailyBillGroup[]>>;
  removeDataItems: (matcher: (item: SubItem) => boolean) => void;
  upsertLocalDataItem: (nextItem: SubItem, matcher: (item: SubItem) => boolean) => void;
  updateLocalBillStatus: (localId: string, status: SyncStatus) => Promise<void>;
  onOfflineConflicts?: (conflicts: OfflineConflict[]) => void;
};

export const usePendingBillQueue = ({
  currentDate,
  getCategoryIcon,
  showToast,
  dataRef,
  loadingRef,
  needsRefetchRef,
  fetchBills,
  setData,
  removeDataItems,
  upsertLocalDataItem,
  updateLocalBillStatus,
  onOfflineConflicts,
}: UsePendingBillQueueParams) => {
  // 防止 AppState 回到前台与 Tab 聚焦同时触发导致并发重放离线队列
  const syncInFlightRef = useRef(false);
  // localId -> 服务端账单 id（撤销/补偿删除时用于定位服务端账单）
  const serverIdByLocalIdRef = useRef<Map<string, number>>(new Map());

  // 重试同步
  // 离线/重试账单补同步成功后，同样触发 streak 打卡与预算轻提醒（均幂等/去重）
  const runPostBillEffectsWithRetryParams = useCallback((retryParams: AddBillParams) => {
    if (!retryParams?.date) return;
    const d = new Date(retryParams.date);
    if (isNaN(d.getTime())) return;
    const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const info: PostBillInfo = {
      amount: Number(retryParams.amount),
      category: retryParams.type_id,
      categoryName: retryParams.type_name,
      date: dateStr,
      type: retryParams.pay_type === 2 ? '2' : '1',
      bookId: retryParams.book_id ?? 0,
    };
    runPostBillEffects(info, showToast);
  }, [showToast]);

  // 统一回放离线队列，并把同步结果映射回当前页面状态
  const performSyncOfflineOps = useCallback(async (
    accountOverride?: string,
    opFilter?: (op: OfflineOp) => boolean
  ) => {
    let account = accountOverride;
    if (!account) {
      account = (await getActiveAccount()) || undefined;
    }
    if (!account) return null;

    // 同步前抓取待同步 add 的 retryParams，成功后补发打卡/预算提醒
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
        const res = await traceAsync('bill.submit.network', 'addBill', () => addBill(p));
        if (res?.code === 200 && res.data) {
          const localId = res.data.client_local_id || p?.client_local_id;
          if (localId) {
            addDataByLocalId.set(localId, res.data);
          }
        }
        return res;
      },
      updateBill: async (p: any) => {
        const res = await traceAsync('bill.update.network', 'updateBill', () => updateBill(p));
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

    if (result.syncedAdd.length > 0) {
      const cancelledSyncedAddIds = new Set<string>();
      for (const localId of result.syncedAdd) {
        if (await isCancelled(account, localId)) {
          cancelledSyncedAddIds.add(localId);
        }
      }
      const compDeletes = cancelledSyncedAddDeletes(
        result.syncedAdd,
        addDataByLocalId as unknown as Map<string, { id: number }>,
        localId => cancelledSyncedAddIds.has(localId)
      );
      let needsRefetchFallback = false;
      result.syncedAdd.forEach(localId => {
        const serverData = addDataByLocalId.get(localId);
        if (serverData) {
          const serverId = serverData.id;
          serverIdByLocalIdRef.current.set(localId, serverId);
          if (compDeletes.has(localId)) return;
          upsertLocalDataItem(
            buildSubItemFromServer(serverData, getCategoryIcon),
            item => item.localId === localId || item.id === serverId
          );
        } else {
          needsRefetchFallback = true;
        }
        const retryParams = retryParamsByLocalId.get(localId);
        if (retryParams) {
          runPostBillEffectsWithRetryParams(retryParams);
        }
      });
      for (const [localId, serverId] of compDeletes) {
        serverIdByLocalIdRef.current.delete(localId);
        try {
          await enqueueDeleteOp(account, {
            entityId: String(serverId),
            billId: serverId,
            compensation: true,
          });
        } catch (error) {
          console.error('Failed to enqueue compensation delete after cancelled sync', error);
        }
      }
      const delIds = [...compDeletes.values()];
      if (delIds.length > 0) {
        delIds.forEach(serverId => removeDataItems(item => item.id === serverId));
        try {
          await syncOfflineOps(account, { addBill: () => Promise.resolve(null), updateBill: () => Promise.resolve(null), deleteBill: (id: number) => deleteBill(id, { raw: true }) });
        } catch (error) {
          console.error('Failed to sync compensation delete after cancelled sync', error);
        }
      }
      if (needsRefetchFallback) {
        if (loadingRef.current) {
          needsRefetchRef.current = true;
        } else {
          fetchBills();
        }
      }
    }

    if (result.syncedUpdate.length > 0) {
      result.syncedUpdate.forEach(serverId => {
        const serverData = updateDataById.get(serverId);
        if (serverData) {
          upsertLocalDataItem(
            buildSubItemFromServer(serverData, getCategoryIcon),
            item => item.id === serverId || item.id === serverData.id
          );
        }
      });
    }

    if (result.syncedDelete.length > 0) {
      const deletedIds = new Set(result.syncedDelete);
      removeDataItems(item => deletedIds.has(item.id));
    }

    if (result.tombstonedAdd.length > 0) {
      const tombstonedSet = new Set(result.tombstonedAdd);
      removeDataItems(item => !!item.localId && tombstonedSet.has(item.localId));
      showToast('该账单已在其他设备删除，无法恢复');
    }

    if (result.failed.length > 0) {
      const failedSet = new Set(result.failed);
      setData(prevData => prevData.map(group => {
        let changed = false;
        const items = group.items.map(item => {
          if (item.localId && failedSet.has(item.localId) && item.syncStatus !== 'failed') {
            changed = true;
            return { ...item, syncStatus: 'failed' as SyncStatus };
          }
          return item;
        });
        return changed ? { ...group, items } : group;
      }));
    }

    if (onOfflineConflicts) {
      try {
        const pendingOps = await getPendingOps(account);
        const conflicts: OfflineConflict[] = pendingOps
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
        onOfflineConflicts(conflicts);
      } catch (error) {
        console.error('Failed to collect offline conflicts', error);
      }
    }

    return { result, addDataByLocalId, updateDataById, retryParamsByLocalId };
  }, [fetchBills, getCategoryIcon, loadingRef, needsRefetchRef, onOfflineConflicts, removeDataItems, runPostBillEffectsWithRetryParams, setData, showToast, upsertLocalDataItem]);

  const handleRetrySync = useCallback(async (localId: string) => {
    const account = await getActiveAccount();
    if (!account) return;
    if (await isCancelled(account, localId)) return;

    // 找到对应的账单项
    const targetItem = dataRef.current
      .flatMap(group => group.items)
      .find(item => item.localId === localId);
    if (!targetItem) return;

    // 更新状态为同步中
    await updateLocalBillStatus(localId, 'syncing');

    const syncInfo = await performSyncOfflineOps(
      account,
      op => op.op === 'add' && (op.clientOpId === localId || op.entityId === localId)
    );
    if (!syncInfo) return;

    if (syncInfo.result.syncedAdd.includes(localId)) {
      showToast('同步成功');
    } else if (syncInfo.result.tombstonedAdd.includes(localId)) {
      showToast('该账单已在其他设备删除，无法恢复');
    } else if (syncInfo.result.failed.length > 0) {
      showToast('同步失败,请重试');
    }

    if (loadingRef.current) {
      needsRefetchRef.current = true;
    }
  }, [dataRef, loadingRef, needsRefetchRef, performSyncOfflineOps, showToast, updateLocalBillStatus]);

  // 重试失败待同步账单：统一回放离线操作队列（同一时间仅允许一个，避免并发重放）
  const retryFailedPendingBills = useCallback(async () => {
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    try {
      const syncInfo = await performSyncOfflineOps();
      if (!syncInfo) return;
      if (syncInfo.result.syncedAdd.length > 0) {
        showToast('离线账单已自动同步');
      }
    } finally {
      syncInFlightRef.current = false;
    }
  }, [performSyncOfflineOps, showToast]);

  useEffect(() => {
    retryFailedPendingBills();
  }, [currentDate, retryFailedPendingBills]);

  // 回到前台/聚焦重试入口：列表加载中仅标记待刷新后返回，避免请求风暴
  const triggerRetryWhenIdle = useCallback(() => {
    if (loadingRef.current) {
      needsRefetchRef.current = true;
      return;
    }
    retryFailedPendingBills();
  }, [loadingRef, needsRefetchRef, retryFailedPendingBills]);

  // 用 ref 持有最新回调，保证 AppState 监听只注册一次、Tab 聚焦不会因依赖变化重复触发
  const triggerRetryWhenIdleRef = useRef(triggerRetryWhenIdle);
  useEffect(() => {
    triggerRetryWhenIdleRef.current = triggerRetryWhenIdle;
  }, [triggerRetryWhenIdle]);

  // App 回到前台时尝试补同步失败/滞留的待同步账单
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        triggerRetryWhenIdleRef.current();
      }
    });
    return () => subscription.remove();
  }, []);

  // Tab 重新聚焦到本页时尝试补同步失败/滞留的待同步账单
  useFocusEffect(
    useCallback(() => {
      triggerRetryWhenIdleRef.current();
    }, [])
  );

  // 乐观新增（本地 localId）删除：写入持久化墓碑 + 移除待同步项 + UI 移除
  const handleDeleteOptimisticBill = useCallback(
    async ({ localId }: { id: number; localId?: string }) => {
      if (!localId) return;

      const serverId = serverIdByLocalIdRef.current.get(localId);
      serverIdByLocalIdRef.current.delete(localId);

      const account = await getActiveAccount();
      if (account) {
        await cancelLocalAdd(account, localId);
        // 若 add 已同步拿到 serverId，转为补偿删除 op
        if (serverId) {
          await enqueueDeleteOp(account, {
            entityId: String(serverId),
            billId: serverId,
            compensation: true,
          });
        }
      }

      removeDataItems(item => item.localId === localId || (serverId != null && item.id === serverId));

      if (account && serverId) {
        try {
          await performSyncOfflineOps(account);
        } catch (error) {
          console.error('Failed to sync delete after local delete', error);
        }
      }
    },
    [performSyncOfflineOps, removeDataItems]
  );

  // 服务端已有账单删除：写 delete op → 乐观移除 → 立即尝试同步
  const handleDeleteServer = useCallback(async (serverId: number, version?: number) => {
    const account = await getActiveAccount();
    let opPersisted = false;
    if (account) {
      try {
        await enqueueDeleteOp(account, {
          entityId: String(serverId),
          billId: serverId,
          baseVersion: version,
        });
        opPersisted = true;
      } catch (error) {
        console.error('Failed to persist delete op', error);
      }
    }

    removeDataItems(item => item.id === serverId);

    if (account && opPersisted) {
      try {
        await performSyncOfflineOps(account);
      } catch (error) {
        console.error('Failed to sync delete op', error);
      }
    }
  }, [performSyncOfflineOps, removeDataItems]);

  return {
    performSyncOfflineOps,
    handleRetrySync,
    handleDeleteOptimisticBill,
    handleDeleteServer,
    retryFailedPendingBills,
    triggerRetryWhenIdle,
    serverIdByLocalIdRef,
  };
};
