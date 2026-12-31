import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { BillRow, DailyBillGroup, SubItem } from '../components/BillGroupItem';
import {
  fetchMonthBillsPaged,
  loadBillMonthCache,
  saveBillMonthCache,
} from '../services/bill';
import type { DailyBill } from '../types/bill';
import { getActiveAccount } from '../utils/storage';
import {
  updatePendingBillStatus,
  getPendingBills,
} from '../utils/pendingBillQueue';
import { getPendingDeletes, getPendingUpdates } from '../utils/offlineOpLog';
import type { OfflineOpLogPayload } from '../utils/offlineOpLog';
import { traceAsync, startManualSpan, reportFirstScreen } from '../utils/perfTracing';
import { computeSummaryFromGroups, mergePendingBillsIntoGroups, mergePendingUpdatesIntoGroups } from '../utils/listSummary';
import {
  buildFlatRows,
  formatBillDate,
  parseBillDate,
  transformDailyBills,
  applyTypeAndOrder,
  recalculateGroup,
} from '../utils/billListUtils';

type SyncStatus = 'syncing' | 'synced' | 'failed';

type DataState = 'online' | 'offline-cached' | 'empty' | 'error';

export const useBillListData = (
  getCategoryIcon: (name: string) => string,
  bookId: number = 0,
  bookReady: boolean = true
) => {
  const [refreshing, setRefreshing] = useState(false);
  const [data, setData] = useState<DailyBillGroup[]>([]);
  // 保持最新 data 可在稳定回调（handleEdit/handleRetrySync）中访问，避免回调依赖 data 频繁重建
  const dataRef = useRef(data);
  useEffect(() => {
    dataRef.current = data;
  }, [data]);
  const [currentDate, setCurrentDate] = useState('');
  const currentDateRef = useRef(currentDate);
  useEffect(() => {
    currentDateRef.current = currentDate;
  }, [currentDate]);
  const loadingRef = useRef(false);
  const [summary, setSummary] = useState({ totalExpense: 0, totalIncome: 0 });
  const [dataState, setDataState] = useState<DataState>('online');
  const needsRefetchRef = useRef(false);
  // 列表请求序列号：仅最新一次请求允许写入 UI/缓存，避免旧响应覆盖新条件
  const fetchSeqRef = useRef(0);
  // 在途请求取消器：新请求发起时取消上一个在途请求
  const inflightAbortRef = useRef<AbortController | null>(null);
  // 月缓存写入防抖：连续请求只保留最后一次待写数据，避免整月全量重复写 AsyncStorage
  const cacheWriteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentBookIdRef = useRef(bookId);
  useEffect(() => {
    currentBookIdRef.current = bookId;
  }, [bookId]);
  const pendingCacheWriteRef = useRef<{ account: string; month: string; bookId: number; list: DailyBill[]; summary: { totalExpense: number; totalIncome: number } } | null>(null);

  const scheduleBillMonthCacheWrite = useCallback((account: string, month: string, list: DailyBill[], monthSummary: { totalExpense: number; totalIncome: number }, targetBookId: number) => {
    // 同一 (account, bookId, month) 覆盖待写数据；不同键立即写（切月/切账本不能丢）
    const pending = pendingCacheWriteRef.current;
    const sameKey = pending && pending.account === account && pending.month === month && pending.bookId === targetBookId;
    if (pendingCacheWriteRef.current && !sameKey) {
      if (cacheWriteTimerRef.current) clearTimeout(cacheWriteTimerRef.current);
      saveBillMonthCache(pendingCacheWriteRef.current.account, pendingCacheWriteRef.current.month, pendingCacheWriteRef.current.list, pendingCacheWriteRef.current.summary, pendingCacheWriteRef.current.bookId)
        .catch(e => console.error('Failed to save month cache', e));
    }
    pendingCacheWriteRef.current = { account, month, bookId: targetBookId, list, summary: monthSummary };
    if (cacheWriteTimerRef.current) clearTimeout(cacheWriteTimerRef.current);
    cacheWriteTimerRef.current = setTimeout(() => {
      cacheWriteTimerRef.current = null;
      const p = pendingCacheWriteRef.current;
      pendingCacheWriteRef.current = null;
      if (p) saveBillMonthCache(p.account, p.month, p.list, p.summary, p.bookId).catch(e => console.error('Failed to save month cache', e));
    }, 1500);
  }, []);

  useEffect(() => () => {
    if (cacheWriteTimerRef.current) {
      clearTimeout(cacheWriteTimerRef.current);
      cacheWriteTimerRef.current = null;
    }
    const p = pendingCacheWriteRef.current;
    pendingCacheWriteRef.current = null;
    if (p) saveBillMonthCache(p.account, p.month, p.list, p.summary, p.bookId).catch(e => console.error('Failed to save month cache', e));
  }, []);

  const [orderBy, setOrderBy] = useState<'ASC' | 'DESC'>('DESC');
  // 保持最新排序/筛选条件可在稳定回调中访问，避免 upsertLocalDataItem 因它们重建
  const orderByRef = useRef(orderBy);
  useEffect(() => {
    orderByRef.current = orderBy;
  }, [orderBy]);
  const [selectedTypeId, setSelectedTypeId] = useState<number | null>(null);
  const selectedTypeIdRef = useRef(selectedTypeId);
  useEffect(() => {
    selectedTypeIdRef.current = selectedTypeId;
  }, [selectedTypeId]);

  // 扁平化列表数据：data 仍是唯一数据源，这里派生 header/item 行序列
  const flatRows = useMemo<BillRow[]>(() => buildFlatRows(data), [data]);

  const mergePendingBills = useCallback((serverData: DailyBillGroup[], pendingBills: SubItem[], pendingDeletes: Set<number> = new Set()) => {
    return mergePendingBillsIntoGroups(serverData, pendingBills, pendingDeletes, currentDate, orderBy, selectedTypeId, formatBillDate);
  }, [currentDate, orderBy, selectedTypeId]);

  useEffect(() => {
    const loadLastDate = async () => {
      try {
        const savedDate = await AsyncStorage.getItem('lastSelectedDate');
        if (savedDate) {
          setCurrentDate(savedDate);
        } else {
          // 如果没有保存的日期，默认使用当前年月
          const now = new Date();
          setCurrentDate(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
        }
      } catch (e) {
        console.error('Failed to load date', e);
      }
    };
    loadLastDate();
  }, []);

  const fetchBills = useCallback(async (isPullRefresh = false) => {
    // 无currentDate或账本未初始化时不发请求，避免重复请求和错误展示；
    if (!currentDate || !bookReady) return;

    // 新请求发起时取消上一个在途请求，并用序列号保证只有最新请求能写 UI/缓存
    inflightAbortRef.current?.abort();
    const controller = new AbortController();
    inflightAbortRef.current = controller;
    const seq = ++fetchSeqRef.current;
    const isStale = () => seq !== fetchSeqRef.current || controller.signal.aborted;

    loadingRef.current = true;
    // P0-2 埋点：bill.load 根 span（缓存/网络子 span 见内部），在下方 finally 结束
    const loadSpan = startManualSpan('bill.load', 'bill load', {
      month: currentDate,
      pullRefresh: isPullRefresh,
    });
    // 仅下拉刷新时展示原生刷新指示器；切月/排序/筛选等静默刷新不打断节奏
    if (isPullRefresh) setRefreshing(true);

    // 先尝试加载离线缓存和待同步账单，确保无论网络状态如何都能展示数据，提升用户体验
    // 但为了避免 UI 跳动：只在最终确定数据源后，统一 setData 一次
    let hasCache = false;
    let pendingBills: SubItem[] = [];
    let pendingDeletes: Set<number> = new Set();
    let pendingUpdates: { billId: number; payload: OfflineOpLogPayload }[] = [];
    let finalDataState: DataState = 'online';
    let nextData: DailyBillGroup[] = [];

    try {
      const account = await getActiveAccount();
      // 子 span：本地缓存读取（待同步账单 + 待同步删除 + 月份缓存）
      const cacheRead = await traceAsync('bill.load.cache', 'read local cache', async () => {
        // 待同步账单按所属账本过滤（旧数据无 book_id 视为默认账本）
        const pending = (account ? await getPendingBills(account) : []).filter(pendingBill => {
          const pendingBookId = pendingBill.retryParams?.book_id ?? pendingBill.bookId ?? 0;
          return pendingBookId === bookId;
        });
        const deletes = account ? await getPendingDeletes(account) : new Set<number>();
        const updates = account ? await getPendingUpdates(account) : [];
        const cached = account ? await loadBillMonthCache(account, currentDate, bookId) : null;
        return { pending, pendingDeletes: deletes, pendingUpdates: updates, cached };
      });
      pendingBills = cacheRead.pending;
      pendingDeletes = cacheRead.pendingDeletes;
      pendingUpdates = cacheRead.pendingUpdates;
      const cachedMonth = cacheRead.cached;

      if (cachedMonth) {
        hasCache = true;

        const transformedCached = transformDailyBills(cachedMonth.list, getCategoryIcon);
        const filteredCached = applyTypeAndOrder(transformedCached, orderBy, selectedTypeId);
        nextData = mergePendingUpdatesIntoGroups(
          mergePendingBills(filteredCached, pendingBills, pendingDeletes),
          pendingUpdates,
          currentDate,
          selectedTypeId,
          formatBillDate,
          getCategoryIcon
        );
        finalDataState = nextData.length === 0 ? 'empty' : 'offline-cached';
      }

      const [year, month] = currentDate.split('-');
      const lastDay = new Date(parseInt(year, 10), parseInt(month, 10), 0).getDate();

      const start = `${currentDate}-01 00:00:00`;
      const end = `${currentDate}-${lastDay} 23:59:59`;
      // 子 span：网络请求
      const res = await traceAsync('bill.load.network', 'request bill list', () => fetchMonthBillsPaged({
        start,
        end,
        orderBy,
        book_id: bookId,
        ...(selectedTypeId ? { type_id: selectedTypeId } : {})
      }, controller.signal));

      if (isStale()) return;

      // fetchMonthBillsPaged 在任一页非 200 时抛错（走下方 catch 保留缓存回退路径），返回即成功
      const transformedData = transformDailyBills(res.list, getCategoryIcon);
      const filteredData = applyTypeAndOrder(transformedData, orderBy, selectedTypeId);
      const mergedData = mergePendingUpdatesIntoGroups(
        mergePendingBills(filteredData, pendingBills, pendingDeletes),
        pendingUpdates,
        currentDate,
        selectedTypeId,
        formatBillDate,
        getCategoryIcon
      );

      nextData = mergedData;
      finalDataState = mergedData.length === 0 ? 'empty' : 'online';

      if (!selectedTypeId) {
        if (isStale()) return;
        if (account) {
          scheduleBillMonthCacheWrite(account, currentDate, res.list, {
            totalExpense: res.totalExpense,
            totalIncome: res.totalIncome,
          }, bookId);
        }
      }
    } catch (error) {
      const isAborted = controller.signal.aborted;
      const errorMessage = error instanceof Error ? error.message : '';
      // 被新请求取消（主动 abort 在 request.ts 中会归一化为 REQUEST_TIMEOUT）或已过期：静默结束
      if (!isStale() && !(errorMessage === 'REQUEST_TIMEOUT' && isAborted)) {
        console.error('Fetch error:', error);

        // 如果没缓存：只用待同步账单回填 UI（避免空白/报错闪烁）
        if (!hasCache) {
          nextData = mergePendingBills([], pendingBills, pendingDeletes);
          finalDataState = nextData.length > 0 ? 'offline-cached' : 'error';
        }
      }
    } finally {
      if (inflightAbortRef.current === controller) {
        inflightAbortRef.current = null;
      }
      const stale = isStale();

      if (!stale) {
        // 统计口径统一：始终由列表展示数据计算，含本地待同步账单，不再直接采用服务端/缓存 summary（issue #16）
        const nextSummary = computeSummaryFromGroups(nextData);
        setSummary(nextSummary);
        setData(nextData);
        setDataState(finalDataState);

        // P0-2 埋点：首屏完成上报（仅首次生效）
        reportFirstScreen({ cacheHit: hasCache, items: nextData.length, dataState: finalDataState });
        loadSpan?.setAttribute('cacheHit', hasCache);
        loadSpan?.setAttribute('items', nextData.length);
        loadSpan?.setAttribute('dataState', finalDataState);
      }
      // bill.load 根 span 无论是否陈旧都要结束，避免泄漏
      loadSpan?.end();

      // 陈旧请求的 finally 不得改动共享状态，最新请求自己会管
      if (!stale) {
        loadingRef.current = false;
        setRefreshing(false);

        if (needsRefetchRef.current) {
          needsRefetchRef.current = false;
          fetchBills();
        }
      }
    }
  }, [bookId, bookReady, currentDate, getCategoryIcon, mergePendingBills, orderBy, scheduleBillMonthCacheWrite, selectedTypeId]);

  useEffect(() => {
    fetchBills();
  }, [fetchBills]);

  const handleDateConfirm = (year: number, month: number) => {
    const formattedMonth = month.toString().padStart(2, '0');
    const newDate = `${year}-${formattedMonth}`;
    setCurrentDate(newDate);
    AsyncStorage.setItem('lastSelectedDate', newDate).catch(e => console.error('Failed to save date', e));
  };

  // 从当前列表移除满足条件的账单项，并同步维护分组统计与顶部汇总
  const removeDataItems = useCallback((matcher: (item: SubItem) => boolean) => {
    setData(prevData => {
      let removedExpense = 0;
      let removedIncome = 0;

      const nextGroups: DailyBillGroup[] = prevData
        .map(group => {
          const filteredItems = group.items.filter(item => {
            if (matcher(item)) {
              const amountAbs = Math.abs(item.rawAmount ?? item.amount);
              if (item.payType === '1') {
                removedExpense += amountAbs;
              } else {
                removedIncome += amountAbs;
              }
              return false;
            }
            return true;
          });

          if (filteredItems.length === 0) return null;
          if (filteredItems.length === group.items.length) return group;
          return recalculateGroup(group.date, filteredItems);
        })
        .filter((g): g is DailyBillGroup => g !== null);

      if (removedExpense > 0 || removedIncome > 0) {
        setSummary(prev => ({
          totalExpense: prev.totalExpense - removedExpense,
          totalIncome: prev.totalIncome - removedIncome,
        }));
      }

      return nextGroups;
    });
  }, []);

  const findSubItemById = useCallback((targetId: number): SubItem | undefined => {
    for (const group of data) {
      const matched = group.items.find(item => item.id === targetId);
      if (matched) return matched;
    }
    return undefined;
  }, [data]);

  const upsertLocalDataItem = useCallback((nextItem: SubItem, matcher: (item: SubItem) => boolean) => {
    setData(prevData => {
      const groups: DailyBillGroup[] = [];

      prevData.forEach(group => {
        const filteredItems = group.items.filter(item => !matcher(item));
        if (filteredItems.length > 0) {
          groups.push(recalculateGroup(group.date, filteredItems));
        }
      });

      if (nextItem.bookId !== undefined && nextItem.bookId !== currentBookIdRef.current) {
        return groups;
      }

      if (selectedTypeIdRef.current && nextItem.typeId !== selectedTypeIdRef.current) {
        return groups;
      }

      const targetDate = formatBillDate(String(nextItem.date));
      if (!targetDate) return groups;

      const targetMonth = targetDate.substring(0, 7);
      if (currentDateRef.current && targetMonth !== currentDateRef.current) {
        return groups;
      }

      const targetIndex = groups.findIndex(group => group.date === targetDate);
      if (targetIndex >= 0) {
        const nextItems = [...groups[targetIndex].items];
        nextItems.push(nextItem);
        nextItems.sort((a, b) => {
          const aTime = parseBillDate(String(a.date))?.getTime() ?? NaN;
          const bTime = parseBillDate(String(b.date))?.getTime() ?? NaN;
          return orderByRef.current === 'ASC' ? aTime - bTime : bTime - aTime;
        });
        groups[targetIndex] = recalculateGroup(groups[targetIndex].date, nextItems);
      } else {
        const newGroup = recalculateGroup(targetDate, [nextItem]);
        groups.push(newGroup);
        groups.sort((a, b) => {
          const dateA = new Date(a.date).getTime();
          const dateB = new Date(b.date).getTime();
          return orderByRef.current === 'ASC' ? dateA - dateB : dateB - dateA;
        });
      }

      return groups;
    });
  }, []);

  // 更新本地账单状态
  const updateLocalBillStatus = useCallback(async (localId: string, status: SyncStatus) => {
    setData(prevData => {
      return prevData.map(group => ({
        ...group,
        items: group.items.map(item => {
          if (item.localId === localId) {
            return {
              ...item,
              syncStatus: status,
              ...(status === 'synced' ? { retryParams: undefined } : {})
            };
          }
          return item;
        })
      }));
    });

    try {
      const account = await getActiveAccount();
      if (account) {
        await updatePendingBillStatus(account, localId, status);
      }
    } catch (error) {
      console.error('Failed to update pending bill status', error);
    }
  }, []);

  return {
    data,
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
    handleDateConfirm,
    findSubItemById,
    removeDataItems,
    upsertLocalDataItem,
    updateLocalBillStatus,
  };
};
