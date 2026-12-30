import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { View, Text, StyleSheet, FlatList, TouchableOpacity, ActivityIndicator, Alert } from 'react-native';
import Animated, { FadeIn, FadeInDown, FadeOut, FadeOutDown, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRoute, RouteProp, useNavigation } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import MonthYearPicker from '../components/MonthYearPicker';
import TypePicker from '../components/TypePicker';
import BillForm, { BillFormRef } from '../components/BillForm';
import type { BillData } from '../types/bill';
import {
  BillRowItem,
  BillRowActionsProvider,
  type BillRow,
  type BillRowActions,
  type SubItem,
} from '../components/BillGroupItem';
import { addBill, moveBillToBook } from '../services/bill';
import { getApiBusinessErrorCode } from '../request';
import type { Book } from '../services/books';
import { useBook } from '../context/BookContext';
import { navigate } from '../utils/navigationRef';
import MoveBookModal from '../components/MoveBookModal';
import BillConflictDialog from '../components/BillConflictDialog';
import CategoryIcon from '@/components/CategoryIcon';
import { useCategory } from '../context/CategoryContext';
import { theme } from '@/theme';
import { MainTabParamList } from '../types/navigation';
import { 
  getActiveAccount,
} from '@/utils/storage';
import {
  enqueuePendingBill,
} from '@/utils/pendingBillQueue';
import {
  enqueueUpdateOp,
  enqueueDeleteOp,
  updatePendingOpPayload,
  isCancelled,
  cancelLocalAdd,
  resolveOfflineOpConflict,
} from '@/utils/offlineOpLog';
import type { OfflineConflict, OfflineOpType } from '@/utils/offlineOpLog';
import { extractConflictCurrent, formatLocalOpSummary } from '../utils/billConflict';
import {
  BillTemplate,
  removeTemplate,
  touchTemplate,
} from '../services/billTemplates';
import { recordBookkeeping } from '../utils/bookkeepingHabit';
import { runPostBillEffects } from '../services/postBillEffects';
import { confirmAutoBill } from '../hooks/useAutoBookkeeping';
import { billRefreshBus } from '../utils/refreshBus';
import { traceAsync, startManualSpan } from '../utils/perfTracing';
import {
  formatBillDate,
  parseBillDate,
  buildSubItemFromServer,
  optimisticAddBill,
} from '../utils/billListUtils';
import { useBillListData } from '../hooks/useBillListData';
import { usePendingBillQueue } from '../hooks/usePendingBillQueue';
import { useUndoToast } from '../hooks/useUndoToast';
import { useBillTemplates } from '../hooks/useBillTemplates';
import { showToast } from '../utils/toast';
import { useAutoBillRoute } from '../hooks/useAutoBillRoute';
import BillListHeader from '../components/BillListHeader';
import TemplateBar from '../components/TemplateBar';

// 同步状态类型
export type SyncStatus = 'syncing' | 'synced' | 'failed';

export type DataState = 'online' | 'offline-cached' | 'empty' | 'error';

interface ConflictDialogState {
  kind: 'offline' | 'moveBook';
  clientOpId?: string;
  entityId?: string;
  op?: OfflineOpType;
  billId?: number;
  bookId?: number;
  bookName?: string;
  actionLabel: string;
  localSummary?: string;
  current: any;
}


const List = () => {
  const insets = useSafeAreaInsets();
  const { getCategoryIcon, categories } = useCategory();
  const route = useRoute<RouteProp<MainTabParamList, 'List'>>();
  const navigation = useNavigation<BottomTabNavigationProp<MainTabParamList, 'List'>>();
  // 保持最新 categories 可在异步回调中访问（自动记账延迟打开表单时）
  const categoriesRef = useRef(categories);
  useEffect(() => {
    categoriesRef.current = categories;
  }, [categories]);
  const [showPicker, setShowPicker] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [highlightedLocalId, setHighlightedLocalId] = useState<string | null>(null);
  const flatListRef = useRef<FlatList>(null);
  const billFormRef = useRef<BillFormRef>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  // 多账本（issue #28）：当前选中账本
  const { currentBookId, currentBookName, books, isReady: booksReady } = useBook();
  // 账单「移动到指定账本」弹窗状态
  const [moveTargetBillId, setMoveTargetBillId] = useState<number | null>(null);
  const [movingBook, setMovingBook] = useState(false);

  // ===== 快捷模板（一键记账） =====
  const { templates, reloadTemplates, saveBillAsTemplate } = useBillTemplates(categories, showToast);

  const {
    dataRef,
    flatRows,
    summary,
    setSummary,
    setData,
    refreshing,
    dataState,
    currentDate,
    currentDateRef,
    setCurrentDate,
    orderBy,
    setOrderBy,
    selectedTypeId,
    setSelectedTypeId,
    loadingRef,
    needsRefetchRef,
    fetchBills,
    handleDateConfirm: confirmDate,
    findSubItemById,
    removeDataItems,
    upsertLocalDataItem,
    updateLocalBillStatus,
  } = useBillListData(getCategoryIcon, currentBookId, booksReady);

  const [showTypePicker, setShowTypePicker] = useState(false);

  // FAB 按压缩放反馈
  const fabScale = useSharedValue(1);
  const fabAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: fabScale.value }],
  }));

  const { autoBillEventIdRef } = useAutoBillRoute(route, navigation, categoriesRef, billFormRef);

  // 外部产生新账单（如周期账单静默生成）时刷新列表
  useEffect(() => {
    const unsubscribe = billRefreshBus.subscribe(() => {
      if (loadingRef.current) {
        needsRefetchRef.current = true;
      } else {
        fetchBills();
      }
    });
    return unsubscribe;
  }, [fetchBills, loadingRef, needsRefetchRef]);

  const [conflictQueue, setConflictQueue] = useState<ConflictDialogState[]>([]);
  const notifiedConflictRef = useRef<Set<string>>(new Set());

  const handleOfflineConflicts = useCallback((conflicts: OfflineConflict[]) => {
    const fresh = conflicts.filter(c => !notifiedConflictRef.current.has(c.clientOpId));
    if (fresh.length === 0) return;
    fresh.forEach(c => notifiedConflictRef.current.add(c.clientOpId));
    setConflictQueue(prev => [...prev, ...fresh.map(c => ({
      kind: 'offline' as const,
      clientOpId: c.clientOpId,
      entityId: c.entityId,
      op: c.op,
      billId: c.billId,
      actionLabel: c.op === 'update' ? '修改账单' : c.op === 'delete' ? '删除账单' : '离线操作',
      localSummary: c.op === 'update' ? formatLocalOpSummary(c.payload) : undefined,
      current: c.current,
    }))]);
  }, []);

  const {
    performSyncOfflineOps,
    handleRetrySync,
    handleDeleteOptimisticBill,
    handleDeleteServer,
    serverIdByLocalIdRef,
  } = usePendingBillQueue({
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
    onOfflineConflicts: handleOfflineConflicts,
  });

  // ===== 记账成功轻量 Toast + 撤销 =====
  const { undoToast, showUndoToast, dismiss } = useUndoToast();

  const handleDateConfirm = (year: number, month: number) => {
    confirmDate(year, month);
    setShowPicker(false);
  };

  const handleAdd = () => {
    autoBillEventIdRef.current = undefined;
    setEditingId(null);
    billFormRef.current?.open();
  };

  // ===== 快捷模板：一键记账 / 删除 / 存模板 =====

  // 一键记账：点一下模板快捷入口，以今天日期直接完成记账
  const handleTemplatePress = (tpl: BillTemplate) => {
    autoBillEventIdRef.current = undefined;
    const now = new Date();
    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    handleBillSubmit({
      amount: tpl.amount,
      category: tpl.categoryId,
      categoryName: tpl.categoryName,
      date: dateStr,
      remark: tpl.name,
      type: tpl.type,
    });

    // 更新最近使用时间，常用模板排最前
    (async () => {
      const account = await getActiveAccount();
      if (!account) return;
      await touchTemplate(account, tpl.id);
      reloadTemplates();
    })();
  };

  const handleTemplateLongPress = (tpl: BillTemplate) => {
    Alert.alert('删除模板', `确定删除「${tpl.name}」快捷模板吗？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          const account = await getActiveAccount();
          if (!account) return;
          await removeTemplate(account, tpl.id);
          reloadTemplates();
        },
      },
    ]);
  };

  const handleEdit = useCallback((id: number) => {
    autoBillEventIdRef.current = undefined;
    let targetItem: SubItem | undefined;
    for (const group of dataRef.current) {
      const item = group.items.find(i => i.id === id);
      if (item) {
        targetItem = item;
        break;
      }
    }
    
    if (targetItem) {
      setEditingId(id);
      // Handle date parsing (supports timestamp string or date string)
      const dateVal = String(targetItem.date);
      const parsedDate = parseBillDate(dateVal);
      const dateObj = parsedDate ?? new Date(dateVal);
      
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
  }, [autoBillEventIdRef, dataRef]);

  // 撤销新增账单：从本地列表与待同步队列移除；若已同步到服务端则补偿删除
  const undoNewBill = useCallback(async (localBill: SubItem) => {
    const localId = localBill.localId;
    if (!localId) return;

    const serverId = serverIdByLocalIdRef.current.get(localId);
    serverIdByLocalIdRef.current.delete(localId);

    const account = await getActiveAccount();
    if (account) {
      // 持久化墓碑：移除 pending add op 并写入 delete tombstone，避免在途 add 回写
      await cancelLocalAdd(account, localId);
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
        const syncInfo = await performSyncOfflineOps(account);
        if (!syncInfo || !syncInfo.result.syncedDelete.includes(serverId)) {
          showToast('撤销未完成，将在稍后自动重试');
        }
      } catch (error) {
        console.error('Failed to sync undo delete op', error);
        showToast('撤销未完成，将在稍后自动重试');
      }
    }
  }, [performSyncOfflineOps, removeDataItems, serverIdByLocalIdRef]);

  useEffect(() => {
    let timeoutId: NodeJS.Timeout;
    let clearId: NodeJS.Timeout;

    if (highlightedLocalId && flatRows.length > 0) {
      const rowIndex = flatRows.findIndex(
        row => row.kind === 'item' && row.item.localId === highlightedLocalId
      );
      if (rowIndex >= 0) {
        timeoutId = setTimeout(() => {
          try {
            flatListRef?.current?.scrollToIndex({ index: rowIndex, animated: true, viewPosition: 0.5 });
          } catch (e) {
            console.warn('scrollToIndex failed', e);
          }
          // Ensure we don't clear highlightedId before the animation has a chance to play fully (3 seconds)
          clearId = setTimeout(() => setHighlightedLocalId(null), 3500);
        }, 500);
      }
    }

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
      if (clearId) clearTimeout(clearId);
    };
  }, [highlightedLocalId, flatRows]);

  const handleAddTombstone = async (localId: string, account: string | null) => {
    if (account) {
      await cancelLocalAdd(account, localId);
    }
    removeDataItems(item => item.localId === localId);
    showToast('该账单已在其他设备删除，无法恢复');
  };

  const handleBillSubmit = async (billData: BillData) => {
    // 防止重复提交
    if (isSubmitting) return;

    // 取出并清空自动记账事件 id：仅本次由自动记账弹窗进入的新增账单需要 ack
    const autoBillEventId = autoBillEventIdRef.current;
    autoBillEventIdRef.current = undefined;

    // 将日期转换为时间戳（毫秒）
    const timestamp = new Date(billData.date).getTime();
    const params = {
      amount: billData.amount,
      type_id: billData.category,
      type_name: billData.categoryName,
      date: timestamp,
      pay_type: Number(billData.type),
      remark: billData.remark || '',
      book_id: currentBookId,
    };

    if (editingId) {
      // P0-2 埋点：修改账单流程
      const editSpan = startManualSpan('bill.update', 'bill update', { billId: editingId });
      const oldItem = findSubItemById(editingId);
      const category = categories.find(c => c.id === billData.category);
      const optimisticEditedItem: SubItem = {
        ...(oldItem ?? {}),
        id: editingId,
        type: billData.categoryName,
        icon: category?.icon || 'icon-qianming',
        remark: billData.remark,
        amount: billData.type === '1' ? -billData.amount : billData.amount,
        typeId: billData.category,
        date: timestamp.toString(),
        payType: billData.type,
        rawAmount: billData.amount,
      };

      if (oldItem) {
        const oldExpense = oldItem.payType === '1' ? Math.abs(oldItem.rawAmount ?? oldItem.amount) : 0;
        const oldIncome = oldItem.payType === '2' ? Math.abs(oldItem.rawAmount ?? oldItem.amount) : 0;
        const newExpense = billData.type === '1' ? billData.amount : 0;
        const newIncome = billData.type === '2' ? billData.amount : 0;

        setSummary(prev => ({
          totalExpense: prev.totalExpense - oldExpense + newExpense,
          totalIncome: prev.totalIncome - oldIncome + newIncome,
        }));
        upsertLocalDataItem(optimisticEditedItem, item => item.id === editingId);
      }

      // 本地尚未同步的新增（id < 0）：不调用 updateBill，字段合并进 add op
      const isLocalUnsynced = editingId < 0 || (oldItem?.id ?? 0) < 0;
      setIsSubmitting(true);
      try {
        if (isLocalUnsynced) {
          const localId = oldItem?.localId;
          const account = await getActiveAccount();
          if (account && localId) {
            await updatePendingOpPayload(account, localId, params);
          }
          showToast('已保存');
          return;
        }

        const account = await getActiveAccount();
        if (!account) {
          throw new Error('未登录');
        }
        // 编辑不改变账单所属账本（跨账本移动走 moveBook 接口）
        const updateParams = {
          amount: params.amount,
          type_id: params.type_id,
          type_name: params.type_name,
          date: params.date,
          pay_type: params.pay_type,
          remark: params.remark,
        };
        await enqueueUpdateOp(account, {
          entityId: String(editingId),
          payload: { ...updateParams, billId: editingId },
          baseVersion: oldItem?.version ?? 0,
        });
        const syncInfo = await performSyncOfflineOps(account);
        const synced = !!syncInfo && syncInfo.result.syncedUpdate.includes(editingId);

        if (synced) {
          const serverData = syncInfo?.updateDataById.get(editingId);
          if (serverData) {
            upsertLocalDataItem(
              buildSubItemFromServer(serverData, getCategoryIcon),
              item => item.id === editingId || item.id === serverData.id
            );
          }
          if (loadingRef.current) {
            needsRefetchRef.current = true;
          }
          showToast('已保存');
        } else if (syncInfo?.result.conflicts.some(c => c.op === 'update' && c.entityId === String(editingId))) {
          // 冲突已入队列，由冲突弹窗处理，不提示失败
        } else {
          showToast('修改失败，已留在本地，稍后自动同步');
        }
      } catch (error: any) {
        console.error('Failed to update bill', error);
        showToast('修改失败，已留在本地，稍后自动同步');
      } finally {
        editSpan?.end();
        setIsSubmitting(false);
        setEditingId(null);
      }

      return;
    }

    // 新增模式: 乐观更新
    // 记录记账习惯（用于漏记检测）
    recordBookkeeping();
    // P0-2 埋点：bill.submit 从点击到本地落库完成（乐观更新 + 待同步落盘），网络同步单独计 span
    const submitSpan = startManualSpan('bill.submit', 'bookkeeping submit', {
      typeId: billData.category,
      payType: billData.type,
    });
    const localBill = optimisticAddBill(billData, categories, getCategoryIcon, currentBookId);
    const shouldShowInCurrentFilter = !selectedTypeId || selectedTypeId === localBill.typeId;

    const billDateStr = formatBillDate(billData.date);
    const billMonth = billDateStr.substring(0, 7);
    const isCurrentMonth = billMonth === currentDate;

    const executeAddBill = async (updateOldUI: boolean, jumpToMonth?: string) => {
      if (shouldShowInCurrentFilter && updateOldUI) {
        upsertLocalDataItem(localBill, item => item.localId === localBill.localId);
        // 更新统计
        setSummary(prev => ({
          totalExpense: billData.type === '1' ? prev.totalExpense + billData.amount : prev.totalExpense,
          totalIncome: billData.type === '2' ? prev.totalIncome + billData.amount : prev.totalIncome,
        }));
      }

      try {
        // 将本地账单保存到 Storage，以便离线时展示和后续重试
        const localId = localBill.localId!;
        const account = await getActiveAccount();
        if (account) {
          const cancelled = await isCancelled(account, localId);
          if (!cancelled) {
            await enqueuePendingBill(account, localBill);
          }
        }
      } catch (error) {
        console.error('Failed to persist local bill', error);
      } finally {
        // 本地落库终点：bill.submit span 在此结束
        submitSpan?.end();
      }

      // 自动记账账单已由用户提交并本地保存：标记 inbox saved 并 ack 原生通知缓冲
      if (autoBillEventId) {
        confirmAutoBill(autoBillEventId);
      }

      if (jumpToMonth) {
        setCurrentDate(jumpToMonth);
        currentDateRef.current = jumpToMonth; // 同步更新 ref 避免接口响应过快拿到老月份
        AsyncStorage.setItem('lastSelectedDate', jumpToMonth).catch(e => console.error('Failed to save date', e));
        setHighlightedLocalId(localBill.localId!);
      }

      try {
        const localId = localBill.localId!;
        const res = await traceAsync('bill.submit.network', 'addBill', () => addBill({ ...params, client_local_id: localId }));

        if (res.code === 200) {
          const account = await getActiveAccount();
          const cancelledNow = account ? await isCancelled(account, localId) : false;
          const serverId = res.data?.id;

          // 已撤销：若服务端已创建成功，写入补偿删除 op 并回放
          if (cancelledNow) {
            if (account && serverId) {
              await enqueueDeleteOp(account, {
                entityId: String(serverId),
                billId: serverId,
                compensation: true,
              });
              await performSyncOfflineOps(account);
            }
            return;
          }

          // 记录服务端 id，供撤销时补偿删除
          if (serverId) {
            serverIdByLocalIdRef.current.set(localId, serverId);
          }
          await updateLocalBillStatus(localId, 'synced');

          // 同步期间若被撤销，补写补偿删除并跳过回写
          const cancelledAfter = account ? await isCancelled(account, localId) : false;
          if (cancelledAfter) {
            if (account && serverId) {
              await enqueueDeleteOp(account, {
                entityId: String(serverId),
                billId: serverId,
                compensation: true,
              });
              await performSyncOfflineOps(account);
            }
            return;
          }

          // P3：记账成功后打卡（streak/里程碑）+ 预算超支轻提醒，不阻塞主流程
          runPostBillEffects({ ...billData, bookId: currentBookId }, showToast);

          if (res.data) {
            const matchedLocalId = res.data.client_local_id || localBill.localId;
            // 避免这里触发重新渲染导致原组件销毁：如果 localId 和原本一致，直接复用
            upsertLocalDataItem(
              buildSubItemFromServer(res.data, getCategoryIcon),
              item => item.localId === matchedLocalId || item.localId === localBill.localId || item.id === serverId
            );
          }
          
          if (loadingRef.current) {
            needsRefetchRef.current = true;
          }
        } else if (res.code === 409) {
          const account = await getActiveAccount();
          await handleAddTombstone(localId, account);
          return;
        } else {
          const account = await getActiveAccount();
          const cancelledNow = account ? await isCancelled(account, localId) : false;
          if (cancelledNow) return;
          await updateLocalBillStatus(localId, 'failed');
          showToast('账单保存失败,点击可重试');
          
          if (loadingRef.current) {
            needsRefetchRef.current = true;
          }
        }
      } catch (error) {
        const localId = localBill.localId!;
        if (getApiBusinessErrorCode(error) === 409) {
          const account = await getActiveAccount();
          await handleAddTombstone(localId, account);
          return;
        }
        const account = await getActiveAccount();
        const cancelledNow = account ? await isCancelled(account, localId) : false;
        if (cancelledNow) return;
        await updateLocalBillStatus(localId, 'failed');
        showToast('账单保存失败,点击可重试');
        
        if (loadingRef.current) {
          needsRefetchRef.current = true;
        }
      }
    };

    if (!isCurrentMonth) {
      Alert.alert(
        '提示',
        '该账单不在当前月份，是否跳转到该月份？',
        [
          {
            text: '取消',
            style: 'cancel',
            onPress: () => {
              executeAddBill(false);
            }
          },
          {
            text: '跳转',
            onPress: () => {
              executeAddBill(false, billMonth);
            }
          }
        ]
      );
      setEditingId(null);
      return;
    }

    setHighlightedLocalId(localBill.localId!);
    executeAddBill(true);
    // 轻量 Toast + 撤销，代替二次确认；附带「存模板」快捷操作
    showUndoToast(
      `已记一笔 ¥${billData.amount.toFixed(2)} · ${billData.categoryName}`,
      () => undoNewBill(localBill),
      { label: '存模板', onPress: () => saveBillAsTemplate(billData) }
    );
    setEditingId(null);
  };

  const onRefresh = useCallback(async () => {
    await fetchBills(true);
    await performSyncOfflineOps();
    await fetchBills();
  }, [fetchBills, performSyncOfflineOps]);

  // 账单移动到指定账本（moveBook）
  const handleMoveBookSelect = useCallback(async (book: Book) => {
    const billId = moveTargetBillId;
    if (billId == null || movingBook) return;
    setMovingBook(true);
    const billVersion = findSubItemById(billId)?.version;
    try {
      await moveBillToBook(billId, book.id, billVersion);
      removeDataItems(item => item.id === billId);
      setMoveTargetBillId(null);
      showToast(`已移动到「${book.name}」`);
    } catch (error: any) {
      if (getApiBusinessErrorCode(error) === 409) {
        const current = extractConflictCurrent(error);
        setConflictQueue(prev => [...prev, {
          kind: 'moveBook',
          billId,
          bookId: book.id,
          bookName: book.name,
          actionLabel: '移动到账本',
          localSummary: `目标账本「${book.name}」`,
          current,
        }]);
      } else {
        showToast(error?.message || '移动失败，请重试');
      }
    } finally {
      setMovingBook(false);
    }
  }, [moveTargetBillId, movingBook, removeDataItems, findSubItemById]);

  const rowActions = useMemo<BillRowActions>(() => ({
    onDeleteSuccess: onRefresh,
    onDelete: handleDeleteOptimisticBill,
    onDeleteServer: (id, version) => handleDeleteServer(id, version),
    onEdit: handleEdit,
    onRetry: handleRetrySync,
    onMoveToBook: (id: number) => setMoveTargetBillId(id),
  }), [onRefresh, handleDeleteOptimisticBill, handleDeleteServer, handleEdit, handleRetrySync]);

  const handleConflictUseServer = async () => {
    const state = conflictQueue[0];
    if (!state) return;
    if (state.kind === 'offline' && state.clientOpId) {
      if (state.entityId) notifiedConflictRef.current.delete(state.clientOpId);
      const account = await getActiveAccount();
      if (account) await resolveOfflineOpConflict(account, state.clientOpId, 'server');
    }
    setConflictQueue(prev => prev.slice(1));
    showToast('已使用服务端版本');
    await fetchBills();
  };

  const handleConflictOverride = async () => {
    const state = conflictQueue[0];
    if (!state) return;
    setConflictQueue(prev => prev.slice(1));
    if (state.kind === 'moveBook') {
      if (state.billId == null || state.bookId == null) return;
      const v = typeof state.current?.version === 'number' ? state.current.version : undefined;
      try {
        await moveBillToBook(state.billId, state.bookId, v);
        removeDataItems(item => item.id === state.billId);
        showToast(`已移动到「${state.bookName ?? ''}」`);
      } catch (error) {
        if (getApiBusinessErrorCode(error) === 409) {
          setConflictQueue(prev => [...prev, { ...state, current: extractConflictCurrent(error) }]);
        } else {
          showToast((error as any)?.message || '移动失败，请重试');
        }
      }
      return;
    }
    if (!state.clientOpId || !state.entityId) return;
    const account = await getActiveAccount();
    if (!account) return;
    await resolveOfflineOpConflict(account, state.clientOpId, 'override');
    notifiedConflictRef.current.delete(state.clientOpId);
    const syncInfo = await performSyncOfflineOps(account);
    if (!syncInfo) return;
    const still = syncInfo.result.conflicts.find(c => c.clientOpId === state.clientOpId);
    if (!still && !syncInfo.result.failed.includes(state.clientOpId) &&
        !syncInfo.result.syncedUpdate.includes(Number(state.entityId)) &&
        !syncInfo.result.syncedDelete.includes(Number(state.entityId))) {
      showToast('同步未完成，请稍后重试');
    }
  };

  const renderRow = useCallback(({ item }: { item: BillRow }) => (
    <BillRowItem
      row={item}
      isHighlighted={item.kind === 'item' && item.item.localId === highlightedLocalId}
    />
  ), [highlightedLocalId]);

  const currentConflict = conflictQueue[0];

  return (
    <View style={styles.root}>
      {dataState === 'offline-cached' && (
        <Animated.View
          style={[styles.offlineBanner, { paddingTop: insets.top + 6 }]}
          entering={FadeInDown.duration(200)}
          exiting={FadeOut.duration(200)}
        >
          <Text style={styles.offlineBannerText}>当前离线，展示缓存账单</Text>
        </Animated.View>
      )}

      {/* 顶部统计栏 */}
      <BillListHeader
        summary={summary}
        orderBy={orderBy}
        onToggleOrder={() => {
          setOrderBy(prev => prev === 'ASC' ? 'DESC' : 'ASC');
        }}
        selectedTypeIdName={selectedTypeId ? categories.find(c => c.id === selectedTypeId)?.name || '全部类型' : '全部类型'}
        currentDate={currentDate}
        onOpenTypePicker={() => setShowTypePicker(true)}
        onOpenDatePicker={() => setShowPicker(true)}
        insetsTop={insets.top}
        bookName={currentBookName}
        onOpenBooks={() => navigate('Books')}
      />
      {/* 快捷模板：一键记账入口（长按删除） */}
      {templates.length > 0 && (
        <TemplateBar
          templates={templates}
          onPress={handleTemplatePress}
          onLongPress={handleTemplateLongPress}
        />
      )}
      {/* 账单列表 */}
      <BillRowActionsProvider value={rowActions}>
        <FlatList
          ref={flatListRef}
          style={styles.scroll}
          contentContainerStyle={[styles.flatListContent, { paddingBottom: 80 + insets.bottom }]}
          data={flatRows}
          renderItem={renderRow}
          keyExtractor={(row) => row.key}
          showsVerticalScrollIndicator={false}
          initialNumToRender={8}
          windowSize={11}
          // 注意：不开启 removeClippedSubviews，会干扰 reanimated 的 entering/exiting 动画
          onScrollToIndexFailed={(info) => {
            const wait = new Promise(resolve => setTimeout(resolve, 500));
            wait.then(() => {
              flatListRef.current?.scrollToIndex({ index: info.index, animated: true, viewPosition: 0.5 });
            });
          }}
          onRefresh={onRefresh}
          refreshing={refreshing}
          ListEmptyComponent={!refreshing ? (
            <View style={styles.emptyContainer}>
              <Text style={styles.emptyText}>
                {dataState === 'error' ? '加载失败，请下拉重试' : '暂无账单数据'}
              </Text>
            </View>
          ) : null}
          // 使用三元运算符，下拉刷新时展示加载指示器；静默刷新不展示，避免大转圈闪烁
          ListFooterComponent={refreshing ? (
            <View style={styles.loaderContainer}>
              <ActivityIndicator size="large" color="#0090FF" />
            </View>
          ) : null}
        />
      </BillRowActionsProvider>
      {/* 底部菜单栏 - 已移动到 Main 组件 */}
      
      <MonthYearPicker
        visible={showPicker}
        currentDate={currentDate}
        onClose={() => setShowPicker(false)}
        onConfirm={handleDateConfirm}
      />

      <TypePicker
        visible={showTypePicker}
        selectedTypeId={selectedTypeId}
        categories={categories}
        onClose={() => setShowTypePicker(false)}
        onSelect={setSelectedTypeId}
        footerHeight={insets.bottom > 0 ? insets.bottom : 16}
      />

      <MoveBookModal
        visible={moveTargetBillId != null}
        title="移动到账本"
        books={books}
        currentBookId={currentBookId}
        busy={movingBook}
        onSelect={handleMoveBookSelect}
        onClose={() => {
          if (!movingBook) setMoveTargetBillId(null);
        }}
      />

      <BillConflictDialog
        visible={!!currentConflict}
        actionLabel={currentConflict?.actionLabel ?? ''}
        localSummary={currentConflict?.localSummary}
        current={currentConflict?.current ?? null}
        onUseServer={handleConflictUseServer}
        onOverride={handleConflictOverride}
      />

      <View style={[styles.fabContainer, { bottom: 40 + insets.bottom }]}>
        <Animated.View style={fabAnimatedStyle} entering={FadeInDown.duration(300)}>
          <TouchableOpacity
            style={styles.fab}
            onPress={handleAdd}
            onPressIn={() => { fabScale.value = withSpring(0.92, { damping: 15, stiffness: 300 }); }}
            onPressOut={() => { fabScale.value = withSpring(1, { damping: 15, stiffness: 300 }); }}
          >
            <CategoryIcon style={styles.fabIcon} icon={'icon-qianming'} size={22} />
          </TouchableOpacity>
        </Animated.View>
        <BillForm
          ref={billFormRef}
          onSubmit={handleBillSubmit}
          onBatchSubmitted={count => showToast(`已连记 ${count} 笔`)}
        />
      </View>

      {undoToast && (
        <Animated.View
          style={[styles.undoToastContainer, { bottom: 96 + insets.bottom }]}
          pointerEvents="box-none"
          entering={FadeInDown.duration(250)}
          exiting={FadeOutDown.duration(200)}
        >
          <View style={styles.undoToast}>
            <Text style={styles.undoToastText} numberOfLines={1}>{undoToast.message}</Text>
            {undoToast.secondary && (
              <TouchableOpacity
                onPress={() => {
                  dismiss(undoToast.secondary?.onPress);
                }}
              >
                <Text style={styles.undoToastAction}>{undoToast.secondary.label}</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              onPress={() => {
                dismiss(undoToast.onUndo);
              }}
            >
              <Text style={styles.undoToastAction}>撤销</Text>
            </TouchableOpacity>
          </View>
        </Animated.View>
      )}

      {isSubmitting && (
        <Animated.View
          style={styles.loadingOverlay}
          entering={FadeIn.duration(150)}
          exiting={FadeOut.duration(200)}
        >
          <View style={styles.loadingBox}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
            <Text style={styles.loadingText}>正在提交...</Text>
          </View>
        </Animated.View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.background.neutral },
  offlineBanner: {
    backgroundColor: '#FFF4E5',
    alignItems: 'center',
    paddingBottom: 8,
  },
  offlineBannerText: {
    color: '#8A4B00',
    fontSize: 12,
    fontWeight: '600',
  },
  fabContainer: {
    position: 'absolute',
    right: 20,
    zIndex: 100,
  },
  fab: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: theme.colors.primary,
    opacity: 0.65,
    justifyContent: 'center',
    alignItems: 'center',
    elevation: 5,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3,
    shadowRadius: 3,
  },
  fabIcon: {
    color: theme.colors.text.inverse,
  },

  flatListContent: { paddingBottom: 80 },
  scroll: { flex: 1, marginTop: 0 },
  loaderContainer: {
    paddingVertical: 20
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
  undoToastContainer: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 900,
  },
  undoToast: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.8)',
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: 10,
    maxWidth: '90%',
  },
  undoToastText: {
    color: '#FFFFFF',
    fontSize: 14,
    marginRight: 12,
    flexShrink: 1,
  },
  undoToastAction: {
    color: theme.colors.primary,
    fontSize: 14,
    fontWeight: 'bold',
    marginRight: 12,
  },
});

export default List;
