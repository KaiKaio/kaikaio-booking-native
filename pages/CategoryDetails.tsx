import React, { useState, useEffect, useCallback, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, FlatList, ActivityIndicator, Alert, AppState } from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { MaterialIcons } from '@expo/vector-icons';
import CategoryIcon from '@/components/CategoryIcon.tsx';
import { RootStackParamList } from '@/types/navigation';
import { useCategory } from '../context/CategoryContext';
import MonthSelector from '@/components/MonthSelector';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { theme } from '@/theme';
import { fetchMonthBillsPaged } from '../services/bill';
import { formatLocalOpSummary } from '../utils/billConflict';
import { computeSummaryFromGroups } from '@/utils/listSummary';
import { useBook } from '../context/BookContext';
import { DailyBill, BillDetail } from '../types/bill';
import BillGroupItem, { DailyBillGroup, SubItem } from '@/components/BillGroupItem';
import BillForm, { BillFormRef } from '@/components/BillForm';
import BillConflictDialog from '@/components/BillConflictDialog';
import type { BillData } from '../types/bill';
import { getActiveAccount } from '../utils/storage';
import {
  enqueueUpdateOp,
  enqueueDeleteOp,
  updatePendingOpPayload,
  isCancelled,
  cancelLocalAdd,
  resolveOfflineOpConflict,
  getPendingOps,
  getPendingDeletes,
  getPendingUpdates,
} from '../utils/offlineOpLog';
import type { OfflineOpType } from '../utils/offlineOpLog';
import { getPendingBills } from '../utils/pendingBillQueue';
import { recalculateGroup } from '../utils/billListUtils';
import { showToast } from '../utils/toast';
import {
  buildCategoryDetailsUpdateGroups,
  performCategoryDetailsSync,
} from '../utils/categoryDetailsOffline';
import type { CategoryDetailsSyncInfo } from '../utils/categoryDetailsOffline';

type CategoryDetailsConflictState = {
  kind: 'offline';
  clientOpId: string;
  entityId: string;
  op: OfflineOpType;
  billId?: number;
  actionLabel: string;
  localSummary?: string;
  current: any;
};

type CategoryDetailsNavigationProp = NativeStackNavigationProp<RootStackParamList, 'CategoryDetails'>;
type CategoryDetailsRouteProp = RouteProp<RootStackParamList, 'CategoryDetails'>;

interface CategoryDetailsProps {
  navigation: CategoryDetailsNavigationProp;
  route: CategoryDetailsRouteProp;
}

const CategoryDetails: React.FC<CategoryDetailsProps> = ({ navigation, route }) => {
  const { type_id, type_name } = route.params;
  const insets = useSafeAreaInsets();
  const { getCategoryItem, getCategoryIcon } = useCategory();
  const { currentBookId } = useBook();

  const [currentMonth, setCurrentMonth] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });

  const [data, setData] = useState<DailyBillGroup[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [summary, setSummary] = useState({ totalExpense: 0, totalIncome: 0 });
  const [editingId, setEditingId] = useState<number | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [conflictQueue, setConflictQueue] = useState<CategoryDetailsConflictState[]>([]);

  const billFormRef = useRef<BillFormRef>(null);
  const inflightAbortRef = useRef<AbortController | null>(null);
  const editingVersionRef = useRef<number | undefined>(undefined);
  const dataRef = useRef(data);
  const notifiedConflictRef = useRef<Set<string>>(new Set());
  const syncInFlightRef = useRef(false);

  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  useEffect(() => {
    return () => {
      inflightAbortRef.current?.abort();
      inflightAbortRef.current = null;
    };
  }, []);

  const getCategoryItemMemo = React.useMemo(() => {
    return getCategoryItem(type_id);
  }, [type_id, getCategoryItem]);

  const handleGoBack = () => {
    navigation.goBack();
  };

  const applyOfflineConflicts = useCallback((syncInfo: CategoryDetailsSyncInfo | null) => {
    if (!syncInfo || syncInfo.conflicts.length === 0) return;
    const fresh = syncInfo.conflicts.filter(c => !notifiedConflictRef.current.has(c.clientOpId));
    if (fresh.length === 0) return;
    fresh.forEach(c => notifiedConflictRef.current.add(c.clientOpId));
    setConflictQueue(prev => [
      ...prev,
      ...fresh.map(c => ({
        kind: 'offline' as const,
        clientOpId: c.clientOpId,
        entityId: c.entityId,
        op: c.op,
        billId: c.billId,
        actionLabel: c.op === 'update' ? '修改账单' : c.op === 'delete' ? '删除账单' : '离线操作',
        localSummary: c.op === 'update' ? formatLocalOpSummary(c.payload) : undefined,
        current: c.current,
      })),
    ]);
  }, []);

  // 转换数据格式
  const transformDailyBills = useCallback((list: DailyBill[]): DailyBillGroup[] => {
    return list.map((daily: DailyBill) => {
      let dailyTotal = 0;
      let dailyIncome = 0;

      const items: SubItem[] = daily.bills.map((bill: BillDetail) => {
        const amount = bill.amount;
        const isExpense = bill.pay_type === 1;
        const displayAmount = isExpense ? -amount : amount;

        if (isExpense) {
          dailyTotal += amount;
        } else {
          dailyIncome += amount;
        }

        return {
          id: bill.id,
          type: bill.type_name,
          icon: getCategoryIcon(bill.type_name),
          remark: bill.remark,
          amount: displayAmount,
          typeId: bill.type_id,
          payType: String(bill.pay_type) as '1' | '2',
          date: bill.date,
          rawAmount: amount,
          ...(bill.version !== undefined ? { version: bill.version } : {}),
        };
      });

      return {
        date: daily.date,
        total: dailyTotal,
        income: dailyIncome,
        items,
      };
    });
  }, [getCategoryIcon]);

  // 获取账单数据
  const fetchBills = useCallback(async () => {
    if (!currentMonth) return;

    inflightAbortRef.current?.abort();
    const controller = new AbortController();
    inflightAbortRef.current = controller;

    setRefreshing(true);

    try {
      const [year, month] = currentMonth.split('-');
      const lastDay = new Date(parseInt(year, 10), parseInt(month, 10), 0).getDate();

      const start = `${currentMonth}-01 00:00:00`;
      const end = `${currentMonth}-${lastDay} 23:59:59`;

      const res = await fetchMonthBillsPaged(
        {
          start,
          end,
          orderBy: 'DESC',
          type_id,
          book_id: currentBookId,
        },
        controller.signal
      );

      if (controller.signal.aborted || inflightAbortRef.current !== controller) {
        return;
      }

      const transformedData = transformDailyBills(res.list);
      let mergedData = transformedData;
      try {
        const account = await getActiveAccount();
        if (account && !controller.signal.aborted && inflightAbortRef.current === controller) {
          const [rawPendingBills, pendingDeletes, pendingUpdates] = await Promise.all([
            getPendingBills(account),
            getPendingDeletes(account),
            getPendingUpdates(account),
          ]);
          const pendingBills = rawPendingBills.filter(pendingBill => {
            const pendingBookId = pendingBill.retryParams?.book_id ?? pendingBill.bookId ?? 0;
            return pendingBookId === currentBookId;
          });
          mergedData = buildCategoryDetailsUpdateGroups(
            transformedData,
            pendingUpdates,
            pendingDeletes,
            pendingBills,
            currentMonth,
            type_id,
            getCategoryIcon
          );
        }
      } catch (error) {
        console.error('Failed to merge offline ops into category bills', error);
      }

      if (controller.signal.aborted || inflightAbortRef.current !== controller) {
        return;
      }

      setData(mergedData);
      setSummary(computeSummaryFromGroups(mergedData));
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : '';
      if (controller.signal.aborted || errorMessage === 'REQUEST_ABORTED') {
        return;
      }
      console.error('Fetch error:', error);
    } finally {
      if (inflightAbortRef.current === controller) {
        inflightAbortRef.current = null;
        setRefreshing(false);
      }
    }
  }, [currentMonth, type_id, transformDailyBills, currentBookId, getCategoryIcon]);

  const retryFailedPendingOps = useCallback(async (options?: { showSyncedToast?: boolean; refetch?: boolean }) => {
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    const showSyncedToast = options?.showSyncedToast ?? true;
    const shouldRefetch = options?.refetch ?? true;
    try {
      const account = await getActiveAccount();
      if (!account) return;
      const pendingOps = await getPendingOps(account);
      if (pendingOps.length === 0) return;
      const syncInfo = await performCategoryDetailsSync(account);
      if (!syncInfo) return;
      applyOfflineConflicts(syncInfo);
      const changed =
        syncInfo.result.syncedAdd.length > 0 ||
        syncInfo.result.syncedUpdate.length > 0 ||
        syncInfo.result.syncedDelete.length > 0;
      if (changed) {
        if (showSyncedToast && syncInfo.result.syncedAdd.length > 0) {
          showToast('离线账单已自动同步');
        }
        if (shouldRefetch) {
          await fetchBills();
        }
      }
    } catch (error) {
      console.error('Failed to retry offline ops', error);
    } finally {
      syncInFlightRef.current = false;
    }
  }, [applyOfflineConflicts, fetchBills]);

  useEffect(() => {
    fetchBills();
  }, [fetchBills]);

  useEffect(() => {
    retryFailedPendingOps();
  }, [retryFailedPendingOps]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        retryFailedPendingOps();
      }
    });
    return () => subscription.remove();
  }, [retryFailedPendingOps]);

  const onRefresh = async () => {
    await retryFailedPendingOps({ showSyncedToast: false, refetch: false });
    await fetchBills();
  };

  // 编辑账单
  const handleEdit = (id: number) => {
    let targetItem: SubItem | undefined;
    for (const group of data) {
      const item = group.items.find(i => i.id === id);
      if (item) {
        targetItem = item;
        break;
      }
    }

    if (targetItem) {
      setEditingId(id);
      editingVersionRef.current = targetItem.version;
      // 解析日期
      let dateObj: Date;
      const dateVal = String(targetItem.date);
      if (/^\d+$/.test(dateVal)) {
        dateObj = new Date(parseInt(dateVal, 10));
      } else {
        dateObj = new Date(dateVal);
      }

      const year = dateObj.getFullYear();
      const month = String(dateObj.getMonth() + 1).padStart(2, '0');
      const day = String(dateObj.getDate()).padStart(2, '0');
      const dateStr = `${year}-${month}-${day}`;

      billFormRef.current?.open({
        amount: targetItem.rawAmount,
        category: targetItem.typeId,
        categoryName: targetItem.type,
        date: dateStr,
        remark: targetItem.remark,
        type: targetItem.payType
      });
    }
  };

  // 提交编辑
  const handleBillSubmit = async (billData: BillData) => {
    if (isSubmitting || !editingId) return;

    const timestamp = new Date(billData.date).getTime();
    const params = {
      id: editingId,
      amount: billData.amount,
      type_id: billData.category,
      type_name: billData.categoryName,
      date: timestamp,
      pay_type: Number(billData.type),
      remark: billData.remark || ''
    };

    const oldItem = dataRef.current
      .flatMap(g => g.items)
      .find(i => i.id === editingId);
    const version = oldItem?.version ?? editingVersionRef.current;
    const patch = {
      amount: params.amount,
      type_id: params.type_id,
      type_name: params.type_name,
      date: params.date,
      pay_type: params.pay_type,
      remark: params.remark,
    };

    setIsSubmitting(true);
    try {
      // 本地未同步新增（id < 0）：更新 pending add op 的 payload，不新建 update op
      const isLocalUnsynced = editingId < 0 || (oldItem?.id ?? 0) < 0;
      if (isLocalUnsynced) {
        const localId = oldItem?.localId;
        const account = await getActiveAccount();
        if (account && localId) {
          await updatePendingOpPayload(account, localId, patch);
        }
        showToast('已保存');
        setEditingId(null);
        await fetchBills();
        return;
      }

      const account = await getActiveAccount();
      if (!account) {
        throw new Error('未登录');
      }
      await enqueueUpdateOp(account, {
        entityId: String(editingId),
        payload: { ...patch, billId: editingId },
        baseVersion: version,
      });

      const syncInfo = await performCategoryDetailsSync(account);
      applyOfflineConflicts(syncInfo);
      const synced = !!syncInfo && syncInfo.result.syncedUpdate.includes(editingId);
      if (synced) {
        showToast('已保存');
      } else if (syncInfo?.conflicts.some(c => c.op === 'update' && c.entityId === String(editingId))) {
        // 冲突已入队列，由冲突弹窗处理，不提示失败
      } else {
        showToast('修改失败，已留在本地，稍后自动同步');
      }
      setEditingId(null);
      await fetchBills();
    } catch (error: any) {
      console.error('Failed to update bill', error);
      showToast('修改失败，已留在本地，稍后自动同步');
      setEditingId(null);
      await fetchBills();
    } finally {
      setIsSubmitting(false);
    }
  };

  // 从当前列表移除满足条件的账单项，并维护分组统计与顶部汇总
  const removeDataItems = useCallback((matcher: (item: SubItem) => boolean) => {
    const nextGroups: DailyBillGroup[] = [];
    dataRef.current.forEach(group => {
      const filteredItems = group.items.filter(item => !matcher(item));
      if (filteredItems.length === 0) return;
      if (filteredItems.length === group.items.length) {
        nextGroups.push(group);
        return;
      }
      nextGroups.push(recalculateGroup(group.date, filteredItems));
    });
    dataRef.current = nextGroups;
    setData(nextGroups);
    setSummary(computeSummaryFromGroups(nextGroups));
  }, []);

  // 删除服务端账单（带乐观锁版本）：写入离线 delete op → 乐观移除 → 立即尝试同步
  const handleDeleteServer = async (serverId: number, version?: number) => {
    const item = dataRef.current.flatMap(g => g.items).find(i => i.id === serverId);
    const v = version ?? item?.version;
    const account = await getActiveAccount();
    let opPersisted = false;
    if (account) {
      try {
        await enqueueDeleteOp(account, {
          entityId: String(serverId),
          billId: serverId,
          baseVersion: v,
        });
        opPersisted = true;
      } catch (error) {
        console.error('Failed to persist delete op', error);
      }
    }

    removeDataItems(i => i.id === serverId);

    if (account && opPersisted) {
      try {
        const syncInfo = await performCategoryDetailsSync(account);
        if (syncInfo) {
          applyOfflineConflicts(syncInfo);
          if (syncInfo.result.syncedDelete.includes(serverId)) {
            showToast('账单已删除');
          } else if (syncInfo.result.conflicts.some(c => c.op === 'delete' && c.entityId === String(serverId))) {
            // 冲突由冲突弹窗处理
          } else {
            showToast('删除失败，已留在本地，稍后自动同步');
          }
        } else {
          showToast('删除失败，已留在本地，稍后自动同步');
        }
        await fetchBills();
      } catch (error) {
        console.error('Failed to sync delete op', error);
        showToast('删除失败，已留在本地，稍后自动同步');
        await fetchBills();
      }
    }
  };

  // 删除账单（本地未同步新增走 cancelLocalAdd；兼容无 localId 的旧路径）
  const handleDelete = async ({ id, localId }: { id: number; localId?: string }) => {
    if (localId) {
      Alert.alert(
        '确认删除',
        '确定要删除这条账单吗？',
        [
          { text: '取消', style: 'cancel' },
          {
            text: '删除',
            style: 'destructive',
            onPress: async () => {
              const account = await getActiveAccount();
              if (account) {
                try {
                  await cancelLocalAdd(account, localId);
                } catch (error) {
                  console.error('Failed to cancel local add', error);
                }
              }
              removeDataItems(item => item.localId === localId || item.id === id);
              showToast('账单已删除');
            },
          },
        ]
      );
      return;
    }

    const item = dataRef.current.flatMap(g => g.items).find(i => i.id === id);
    Alert.alert(
      '确认删除',
      '确定要删除这条账单吗？',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: async () => {
            await handleDeleteServer(id, item?.version);
          },
        },
      ]
    );
  };

  // 重试同步失败/滞留的本地新增（与 List 页 handleRetrySync 一致）
  const handleRetry = async (localId: string) => {
    const account = await getActiveAccount();
    if (!account) return;
    if (await isCancelled(account, localId)) return;

    const targetItem = dataRef.current
      .flatMap(group => group.items)
      .find(item => item.localId === localId);
    if (!targetItem) return;

    setData(prevData => prevData.map(group => ({
      ...group,
      items: group.items.map(item => (
        item.localId === localId ? { ...item, syncStatus: 'syncing' as const } : item
      )),
    })));

    try {
      const syncInfo = await performCategoryDetailsSync(
        account,
        op => op.op === 'add' && (op.clientOpId === localId || op.entityId === localId)
      );
      if (!syncInfo) return;
      applyOfflineConflicts(syncInfo);
      if (syncInfo.result.syncedAdd.includes(localId)) {
        showToast('同步成功');
      } else if (syncInfo.result.tombstonedAdd.includes(localId)) {
        showToast('该账单已在其他设备删除，无法恢复');
      } else if (syncInfo.result.failed.length > 0) {
        showToast('同步失败,请重试');
      }
      await fetchBills();
    } catch (error) {
      console.error('Failed to retry offline add', error);
      showToast('同步失败,请重试');
      await fetchBills();
    }
  };

  const handleConflictUseServer = async () => {
    const state = conflictQueue[0];
    if (!state) return;
    if (state.entityId) notifiedConflictRef.current.delete(state.clientOpId);
    const account = await getActiveAccount();
    if (account) await resolveOfflineOpConflict(account, state.clientOpId, 'server');
    setConflictQueue(prev => prev.slice(1));
    showToast('已使用服务端版本');
    await fetchBills();
  };

  const handleConflictOverride = async () => {
    const state = conflictQueue[0];
    if (!state) return;
    setConflictQueue(prev => prev.slice(1));
    if (!state.clientOpId || !state.entityId) return;
    const account = await getActiveAccount();
    if (!account) return;
    await resolveOfflineOpConflict(account, state.clientOpId, 'override');
    notifiedConflictRef.current.delete(state.clientOpId);
    try {
      const syncInfo = await performCategoryDetailsSync(account);
      if (!syncInfo) return;
      applyOfflineConflicts(syncInfo);
      const still = syncInfo.result.conflicts.find(c => c.clientOpId === state.clientOpId);
      if (!still && !syncInfo.result.failed.includes(state.clientOpId) &&
          !syncInfo.result.syncedUpdate.includes(Number(state.entityId)) &&
          !syncInfo.result.syncedDelete.includes(Number(state.entityId))) {
        showToast('同步未完成，请稍后重试');
      }
      await fetchBills();
    } catch (error) {
      console.error('Failed to sync conflict override', error);
    }
  };

  // 渲染账单项
  const renderBillItem = ({ item }: { item: DailyBillGroup }) => (
    <BillGroupItem
      item={item}
      highlightedLocalId={null}
      onDeleteSuccess={onRefresh}
      onDelete={handleDelete}
      onDeleteServer={handleDeleteServer}
      onEdit={handleEdit}
      onRetry={handleRetry}
    />
  );

  const currentConflict = conflictQueue[0];

  return (
    <View style={styles.container}>
      {/* Safe Area Background */}
      <View style={{ height: insets.top, backgroundColor: theme.colors.background.paper }} />
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity style={styles.backButton} onPress={handleGoBack}>
          <MaterialIcons name="arrow-back-ios" size={24} color={theme.colors.primary} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>明细</Text>
        <View style={styles.placeholder} />
      </View>

      {/* 主内容 */}
      <View style={styles.content}>
        <View style={styles.infoCard}>
          <View style={[styles.iconWrapper, getCategoryItemMemo?.background_color && { backgroundColor: getCategoryItemMemo.background_color }]}>
            <CategoryIcon icon={getCategoryItemMemo?.icon || 'question'} size={22} />
          </View>
          <Text style={styles.value}>{type_name}</Text>
        </View>

        <MonthSelector
          type_id={type_id}
          currentMonth={currentMonth}
          onCurrentMonthChange={setCurrentMonth}
          bookId={currentBookId}
        />

        {/* 统计信息 */}
        <View style={styles.summaryCard}>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>总支出：</Text>
            <Text style={styles.summaryValue}>¥{summary.totalExpense.toFixed(2)}</Text>
          </View>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>总收入：</Text>
            <Text style={styles.summaryValue}>¥{summary.totalIncome.toFixed(2)}</Text>
          </View>
        </View>

        {/* 账单列表 */}
        <FlatList
          style={styles.list}
          contentContainerStyle={[styles.listContent, { paddingBottom: insets.bottom }]}
          data={data}
          renderItem={renderBillItem}
          keyExtractor={(item) => item.date}
          showsVerticalScrollIndicator={false}
          onRefresh={onRefresh}
          refreshing={refreshing}
          ListEmptyComponent={!refreshing ? (
            <View style={styles.emptyContainer}>
              <Text style={styles.emptyText}>暂无账单数据</Text>
            </View>
          ) : null}
          ListFooterComponent={refreshing ? (
            <View style={styles.loaderContainer}>
              <ActivityIndicator size="large" color={theme.colors.primary} />
            </View>
          ) : null}
        />
      </View>

      {/* 编辑表单 */}
      <BillForm ref={billFormRef} onSubmit={handleBillSubmit} />

      {/* 提交中遮罩 */}
      {isSubmitting && (
        <View style={styles.loadingOverlay}>
          <View style={styles.loadingBox}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={styles.loadingText}>正在提交...</Text>
          </View>
        </View>
      )}

      <BillConflictDialog
        visible={!!currentConflict}
        actionLabel={currentConflict?.actionLabel ?? ''}
        localSummary={currentConflict?.localSummary}
        current={currentConflict?.current ?? null}
        onUseServer={handleConflictUseServer}
        onOverride={handleConflictOverride}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background.default,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: theme.colors.background.paper,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border
  },
  backButton: {
    padding: theme.spacing.sm,
  },
  headerTitle: {
    fontSize: theme.typography.size.lg,
    fontWeight: theme.typography.weight.bold,
    color: theme.colors.text.primary,
  },
  placeholder: {
    width: 40,
  },
  content: {
    flex: 1,
    padding: theme.spacing.md,
  },
  infoCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: theme.colors.background.paper,
    borderRadius: theme.spacing.radius.md,
    padding: theme.spacing.md,
    marginBottom: theme.spacing.md,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 1,
    elevation: 1,
  },
  value: {
    fontSize: theme.typography.size.md,
    color: theme.colors.text.primary,
    fontWeight: theme.typography.weight.bold,
  },
  iconWrapper: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: theme.colors.background.primaryLight,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: theme.spacing.md,
  },
  summaryCard: {
    backgroundColor: theme.colors.background.paper,
    borderRadius: theme.spacing.radius.md,
    padding: theme.spacing.md,
    marginBottom: theme.spacing.md,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 1,
    elevation: 1,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: theme.spacing.xs,
  },
  summaryLabel: {
    fontSize: theme.typography.size.md,
    color: theme.colors.text.secondary,
  },
  summaryValue: {
    fontSize: theme.typography.size.lg,
    color: theme.colors.text.primary,
    fontWeight: theme.typography.weight.bold,
  },
  list: {
    flex: 1,
  },
  listContent: {
    paddingBottom: 16,
  },
  emptyContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 32,
  },
  emptyText: {
    color: theme.colors.text.secondary,
    fontSize: 14,
  },
  loaderContainer: {
    paddingVertical: 20,
  },
  loadingOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.3)',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 999,
  },
  loadingBox: {
    backgroundColor: theme.colors.background.paper,
    padding: 20,
    borderRadius: 10,
    alignItems: 'center',
    elevation: 5,
  },
  loadingText: {
    marginTop: 10,
    color: theme.colors.text.primary,
    fontSize: 14,
  },
});

export default CategoryDetails;
