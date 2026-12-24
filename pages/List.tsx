import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { View, Text, StyleSheet, FlatList, TouchableOpacity, ActivityIndicator, Alert, Platform, ToastAndroid, ScrollView, AppState } from 'react-native';
import Animated, { FadeIn, FadeInDown, FadeOut, FadeOutDown, LinearTransition, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRoute, RouteProp, useNavigation, useFocusEffect } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import MonthYearPicker from '../components/MonthYearPicker';
import TypePicker from '../components/TypePicker';
import AnimatedNumber from '../components/AnimatedNumber';
import BillForm, { BillData, BillFormRef } from '../components/BillForm';
import {
  BillRowItem,
  BillRowActionsProvider,
  type BillRow,
  type BillRowActions,
  DailyBillGroup,
  SubItem,
} from '../components/BillGroupItem';
import { getBillList, addBill, updateBill, deleteBill, loadBillMonthCache, saveBillMonthCache } from '../services/bill';
import { BillDetail, DailyBill } from '../types/bill';
import CategoryIcon from '@/components/CategoryIcon';
import { useCategory } from '../context/CategoryContext';
import { theme } from '@/theme';
import { MainTabParamList } from '../types/navigation';
import { 
  getActiveAccount,
} from '@/utils/storage';
import {
  enqueuePendingBill,
  updatePendingBillStatus,
  getPendingBills,
} from '@/utils/pendingBillQueue';
import {
  syncOfflineOps,
  enqueueUpdateOp,
  enqueueDeleteOp,
  updatePendingOpPayload,
  getPendingDeletes,
  isCancelled,
  cancelLocalAdd,
} from '@/utils/offlineOpLog';
import type { OfflineOp } from '@/utils/offlineOpLog';
import {
  BillTemplate,
  loadTemplates,
  addTemplate,
  removeTemplate,
  touchTemplate,
} from '../services/billTemplates';
import { recordBookkeeping } from '../utils/bookkeepingHabit';
import { runPostBillEffects, PostBillInfo } from '../services/postBillEffects';
import { confirmAutoBill } from '../hooks/useAutoBookkeeping';
import { billRefreshBus } from '../utils/refreshBus';
import { traceAsync, startManualSpan, reportFirstScreen } from '../utils/perfTracing';

// 同步状态类型
type SyncStatus = 'syncing' | 'synced' | 'failed';

type DataState = 'online' | 'offline-cached' | 'empty' | 'error';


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
  const [showPicker, setShowPicker] = useState(false);
  const loadingRef = useRef(false);
  // 防止 AppState 回到前台与 Tab 聚焦同时触发导致并发重放离线队列
  const syncInFlightRef = useRef(false);
  const [summary, setSummary] = useState({ totalExpense: 0, totalIncome: 0 });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [dataState, setDataState] = useState<DataState>('online');
  const [highlightedLocalId, setHighlightedLocalId] = useState<string | null>(null);
  const flatListRef = useRef<FlatList>(null);
  const needsRefetchRef = useRef(false);
  // 列表请求序列号：仅最新一次请求允许写入 UI/缓存，避免旧响应覆盖新条件
  const fetchSeqRef = useRef(0);
  // 在途请求取消器：新请求发起时取消上一个在途请求
  const inflightAbortRef = useRef<AbortController | null>(null);
  // localId -> 服务端账单 id（撤销/补偿删除时用于定位服务端账单）
  const serverIdByLocalIdRef = useRef<Map<string, number>>(new Map());

  
  const billFormRef = useRef<BillFormRef>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  
  // 生成唯一本地ID
  const generateLocalId = () => `local_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

  const [orderBy, setOrderBy] = useState<'ASC' | 'DESC'>('DESC');
  // 保持最新排序/筛选条件可在稳定回调中访问，避免 upsertLocalDataItem 因它们重建
  const orderByRef = useRef(orderBy);
  useEffect(() => {
    orderByRef.current = orderBy;
  }, [orderBy]);
  const [showTypePicker, setShowTypePicker] = useState(false);
  const [selectedTypeId, setSelectedTypeId] = useState<number | null>(null);
  const selectedTypeIdRef = useRef(selectedTypeId);
  useEffect(() => {
    selectedTypeIdRef.current = selectedTypeId;
  }, [selectedTypeId]);

  // 扁平化列表数据：data 仍是唯一数据源，这里派生 header/item 行序列
  const flatRows = useMemo<BillRow[]>(() => {
    const rows: BillRow[] = [];
    data.forEach(group => {
      rows.push({
        kind: 'header',
        key: `header:${group.date}`,
        date: group.date,
        total: group.total,
        income: group.income,
      });
      group.items.forEach(subItem => {
        rows.push({
          kind: 'item',
          key: `item:${subItem.localId || subItem.id}`,
          item: subItem,
        });
      });
    });
    return rows;
  }, [data]);

  // FAB 按压缩放反馈
  const fabScale = useSharedValue(1);
  const fabAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: fabScale.value }],
  }));

  // ===== 快捷模板（一键记账） =====
  const [templates, setTemplates] = useState<BillTemplate[]>([]);

  const reloadTemplates = useCallback(async () => {
    const account = await getActiveAccount();
    if (!account) return;
    const list = await loadTemplates(account);
    setTemplates(list);
  }, []);

  useEffect(() => {
    reloadTemplates();
  }, [reloadTemplates]);

  const formatBillDate = useCallback((dateValue: string) => {
    const dateObj = /^\d+$/.test(dateValue) ? new Date(parseInt(dateValue, 10)) : new Date(dateValue);
    if (Number.isNaN(dateObj.getTime())) return '';

    const year = dateObj.getFullYear();
    const month = String(dateObj.getMonth() + 1).padStart(2, '0');
    const day = String(dateObj.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }, []);

  const transformDailyBills = useCallback((list: DailyBill[]): DailyBillGroup[] => {
    return list.map((daily: DailyBill) => {
      let dailyTotal = 0;
      let dailyIncome = 0;

      const items: SubItem[] = daily.bills.map((bill: BillDetail) => {
        const amount = parseFloat(bill.amount);
        const isExpense = bill.pay_type === '1';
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
          payType: bill.pay_type,
          date: bill.date,
          rawAmount: amount,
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

  const applyTypeAndOrder = useCallback((groups: DailyBillGroup[]) => {
    const sortedGroups = [...groups]
      .map(group => ({ ...group, items: [...group.items] }))
      .sort((a, b) => {
        const dateA = new Date(a.date).getTime();
        const dateB = new Date(b.date).getTime();
        return orderBy === 'ASC' ? dateA - dateB : dateB - dateA;
      });

    return sortedGroups
      .map(group => {
        const filteredItems = selectedTypeId ? group.items.filter(item => item.typeId === selectedTypeId) : group.items;

        const sortedItems = filteredItems.sort((a, b) => {
          const aTime = /^\d+$/.test(String(a.date)) ? parseInt(String(a.date), 10) : new Date(String(a.date)).getTime();
          const bTime = /^\d+$/.test(String(b.date)) ? parseInt(String(b.date), 10) : new Date(String(b.date)).getTime();
          return orderBy === 'ASC' ? aTime - bTime : bTime - aTime;
        });

        const totals = sortedItems.reduce(
          (acc, item) => {
            const absAmount = Math.abs(item.rawAmount ?? item.amount);
            if (item.payType === '1') {
              acc.total += absAmount;
            } else {
              acc.income += absAmount;
            }
            return acc;
          },
          { total: 0, income: 0 }
        );

        return {
          ...group,
          total: totals.total,
          income: totals.income,
          items: sortedItems,
        };
      })
      .filter(group => group.items.length > 0);
  }, [orderBy, selectedTypeId]);

  const mergePendingBills = useCallback((serverData: DailyBillGroup[], pendingBills: SubItem[], pendingDeletes: Set<number> = new Set()) => {
    if (!currentDate || (pendingBills.length === 0 && pendingDeletes.size === 0)) {
      return serverData;
    }

    // 先过滤掉有待同步 delete op 的服务端账单，空分组直接丢弃
    const merged: DailyBillGroup[] = serverData
      .map(group => {
        const filteredItems = pendingDeletes.size > 0
          ? group.items.filter(item => !pendingDeletes.has(item.id))
          : group.items;
        if (filteredItems.length === 0) return null;
        if (filteredItems.length === group.items.length) {
          return { ...group, items: [...group.items] };
        }
        const totals = filteredItems.reduce(
          (acc, item) => {
            const absAmount = Math.abs(item.rawAmount ?? item.amount);
            if (item.payType === '1') {
              acc.total += absAmount;
            } else {
              acc.income += absAmount;
            }
            return acc;
          },
          { total: 0, income: 0 }
        );
        return {
          ...group,
          total: totals.total,
          income: totals.income,
          items: filteredItems,
        };
      })
      .filter((group): group is DailyBillGroup => group !== null);
    const monthPrefix = `${currentDate}-`;

    pendingBills
      .filter(item => item.localId && (item.syncStatus === 'failed' || item.syncStatus === 'syncing'))
      .filter(item => (selectedTypeId ? item.typeId === selectedTypeId : true))
      .forEach(pending => {
        const dateStr = formatBillDate(String(pending.date));
        if (!dateStr.startsWith(monthPrefix)) return;

        const group = merged.find(g => g.date === dateStr);
        const isExpense = pending.payType === '1';
        const amountAbs = Math.abs(pending.rawAmount ?? pending.amount);

        if (group) {
          if (!group.items.find(i => i.localId === pending.localId)) {
            group.items.push(pending);
            group.total += isExpense ? amountAbs : 0;
            group.income += isExpense ? 0 : amountAbs;
          }
        } else {
          const newGroup: DailyBillGroup = {
            date: dateStr,
            total: isExpense ? amountAbs : 0,
            income: isExpense ? 0 : amountAbs,
            items: [pending]
          };
          merged.push(newGroup);
        }
      });

    // 重新排序 items 和 groups
    merged.forEach(group => {
      group.items.sort((a, b) => {
        const aTime = /^\d+$/.test(String(a.date)) ? parseInt(String(a.date), 10) : new Date(String(a.date)).getTime();
        const bTime = /^\d+$/.test(String(b.date)) ? parseInt(String(b.date), 10) : new Date(String(b.date)).getTime();
        return orderBy === 'ASC' ? aTime - bTime : bTime - aTime;
      });
    });

    merged.sort((a, b) => {
      const dateA = new Date(a.date).getTime();
      const dateB = new Date(b.date).getTime();
      return orderBy === 'ASC' ? dateA - dateB : dateB - dateA;
    });

    return merged;
  }, [currentDate, formatBillDate, orderBy, selectedTypeId]);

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
    // 无currentDate时不发请求，避免重复请求和错误展示；
    if (!currentDate) return;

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
    let finalDataState: DataState = 'online';
    let nextData: DailyBillGroup[] = [];
    let nextSummary: { totalExpense: number; totalIncome: number } | null = null;

    try {
      const account = await getActiveAccount();
      // 子 span：本地缓存读取（待同步账单 + 待同步删除 + 月份缓存）
      const cacheRead = await traceAsync('bill.load.cache', 'read local cache', async () => {
        const pending = account ? await getPendingBills(account) : [];
        const deletes = account ? await getPendingDeletes(account) : new Set<number>();
        const cached = account ? await loadBillMonthCache(account, currentDate) : null;
        return { pending, pendingDeletes: deletes, cached };
      });
      pendingBills = cacheRead.pending;
      pendingDeletes = cacheRead.pendingDeletes;
      const cachedMonth = cacheRead.cached;

      if (cachedMonth) {
        hasCache = true;

        const transformedCached = transformDailyBills(cachedMonth.list);
        const filteredCached = applyTypeAndOrder(transformedCached);
        nextData = mergePendingBills(filteredCached, pendingBills, pendingDeletes);
        nextSummary = cachedMonth.summary;
        finalDataState = nextData.length === 0 ? 'empty' : 'offline-cached';
      }

      const [year, month] = currentDate.split('-');
      const lastDay = new Date(parseInt(year, 10), parseInt(month, 10), 0).getDate();

      const start = `${currentDate}-01 00:00:00`;
      const end = `${currentDate}-${lastDay} 23:59:59`;
      // 子 span：网络请求
      const res = await traceAsync('bill.load.network', 'request bill list', () => getBillList({
        start,
        end,
        page: 1,
        page_size: 1000,
        orderBy,
        ...(selectedTypeId ? { type_id: selectedTypeId } : {})
      }, controller.signal));

      if (isStale()) return;

      if (res.code === 200) {
        const transformedData = transformDailyBills(res.data.list);
        const filteredData = applyTypeAndOrder(transformedData);
        const mergedData = mergePendingBills(filteredData, pendingBills, pendingDeletes);

        nextData = mergedData;
        nextSummary = {
          totalExpense: res.data.totalExpense,
          totalIncome: res.data.totalIncome,
        };
        finalDataState = mergedData.length === 0 ? 'empty' : 'online';

        if (!selectedTypeId) {
          if (isStale()) return;
          if (account) {
            await saveBillMonthCache(account, currentDate, res.data.list, {
              totalExpense: res.data.totalExpense,
              totalIncome: res.data.totalIncome,
            });
          }
        }
      } else if (!hasCache) {
        // 没缓存且线上失败：先以 pendingOnly 回填 UI
        nextData = mergePendingBills([], pendingBills, pendingDeletes);
        finalDataState = nextData.length === 0 ? 'error' : 'offline-cached';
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
        // 兜底计算统计（在没拿到 summary 时）
        if (!nextSummary) {
          const computed = nextData.reduce(
            (acc, group) => {
              acc.totalExpense += group.total;
              acc.totalIncome += group.income;
              return acc;
            },
            { totalExpense: 0, totalIncome: 0 }
          );
          nextSummary = computed;
        }

        // 最终只更新一次，避免 UI 频繁跳动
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
  }, [applyTypeAndOrder, currentDate, mergePendingBills, orderBy, selectedTypeId, transformDailyBills]);

  useEffect(() => {
    fetchBills();
  }, [fetchBills]);

  // 处理自动记账参数（剪贴板识别导入 / 支付通知一键记账）
  // 注意：不能在此 effect 里 return clearTimeout(timer)——setParams 会触发本 effect 立即重跑，
  // 重跑前执行的 cleanup 会取消下方要打开表单的定时器，导致表单永远弹不出来。
  // 因此改用 autoBillHandledRef 做幂等防重，且不清理定时器（组件卸载后 billFormRef 为 null，open 是安全空操作）。
  const autoBillHandledRef = useRef(false);
  // 当前自动记账表单对应的事件 id（提交保存成功后用于 ack 原生通知缓冲）
  const autoBillEventIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const autoBill = route.params?.autoBill;
    const autoBillEventId = route.params?.autoBillEventId;
    console.log('[List] autoBill effect triggered');
    if (!autoBill) {
      // 参数被清除，允许下一次自动记账
      autoBillHandledRef.current = false;
      return;
    }
    if (autoBillHandledRef.current) return;
    autoBillHandledRef.current = true;
    autoBillEventIdRef.current = autoBillEventId;

    // 立即清除参数，防止重复触发
    navigation.setParams({ autoBill: undefined, autoBillEventId: undefined });

    // 延迟一点以确保组件已渲染
    setTimeout(() => {
      const billType: '1' | '2' = autoBill.type === 'expense' ? '1' : '2';
      // 根据猜测分类名在用户分类库中按名称匹配，匹配不到则回退该类型首个分类
      const list = categoriesRef.current;
      const matched = autoBill.category
        ? list.find(c => c.name === autoBill.category && c.type === billType)
        : undefined;
      const fallback = list.find(c => c.type === billType);
      const cat = matched || fallback;

      // 账单日期优先取通知时间（autoBill.date 是 ISO 字符串，解析后取本地年月日），
      // 避免 App 被杀后延迟补记把日期记成当天；取不到或非法时回退今天
      const rawBillDate = autoBill.date;
      const parsedBillDate = rawBillDate
        ? new Date(rawBillDate instanceof Date ? rawBillDate.getTime() : String(rawBillDate))
        : null;
      const billDate =
        parsedBillDate && !Number.isNaN(parsedBillDate.getTime()) ? parsedBillDate : new Date();
      const dateStr = `${billDate.getFullYear()}-${String(billDate.getMonth() + 1).padStart(2, '0')}-${String(billDate.getDate()).padStart(2, '0')}`;

      billFormRef.current?.open({
        amount: autoBill.amount,
        category: cat?.id ?? 0,
        categoryName: cat?.name ?? '',
        date: dateStr,
        remark: `[自动识别]${autoBill.merchant ? ` ${autoBill.merchant}` : ''}`,
        type: billType
      }, { prefill: true });
    }, 500);
  }, [route.params, navigation]);

  // 处理「漏记提示等场景」跳转过来直接打开记账表单
  useEffect(() => {
    if (!route.params?.openForm) return;
    navigation.setParams({ openForm: undefined });
    const timer = setTimeout(() => billFormRef.current?.open(), 300);
    return () => clearTimeout(timer);
  }, [route.params, navigation]);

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
  }, [fetchBills]);

  const handleDateConfirm = (year: number, month: number) => {
    const formattedMonth = month.toString().padStart(2, '0');
    const newDate = `${year}-${formattedMonth}`;
    setCurrentDate(newDate);
    AsyncStorage.setItem('lastSelectedDate', newDate).catch(e => console.error('Failed to save date', e));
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

  const showToast = useCallback((message: string) => {
    if (Platform.OS === 'android') {
      ToastAndroid.show(message, ToastAndroid.SHORT);
    } else {
      Alert.alert('提示', message);
    }
  }, []);

  // 将一笔账单保存为快捷模板
  const saveBillAsTemplate = useCallback(async (billData: BillData) => {
    const account = await getActiveAccount();
    if (!account) return;
    const category = categories.find(c => c.id === billData.category);
    await addTemplate(account, {
      name: billData.remark?.trim() || billData.categoryName,
      amount: billData.amount,
      categoryId: billData.category,
      categoryName: billData.categoryName,
      categoryIcon: category?.icon || 'icon-qianming',
      type: billData.type,
    });
    await reloadTemplates();
    showToast('已保存为快捷模板');
  }, [categories, reloadTemplates, showToast]);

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
      let dateObj: Date;
      const dateVal = String(targetItem.date);
      // If it's a timestamp (all digits)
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
  }, []);

  // 乐观更新: 立即添加本地账单
  const optimisticAddBill = (billData: BillData): SubItem => {
    const localId = generateLocalId();
    const isExpense = billData.type === '1';
    const category = categories.find(c => c.id === billData.category);
    
    return {
      id: -Date.now(), // 临时负ID
      type: billData.categoryName,
      icon: category?.icon || 'icon-qianming',
      remark: billData.remark,
      amount: isExpense ? -billData.amount : billData.amount,
      typeId: billData.category,
      date: new Date(billData.date).getTime().toString(),
      payType: billData.type,
      rawAmount: billData.amount,
      syncStatus: 'syncing',
      localId,
      retryParams: {
        amount: billData.amount.toFixed(2),
        type_id: billData.category,
        type_name: billData.categoryName,
        date: new Date(billData.date).getTime(),
        pay_type: billData.type,
        remark: billData.remark || '',
        client_local_id: localId,
      }
    };
  };

  const recalculateGroup = useCallback((date: string, items: SubItem[]): DailyBillGroup => {
    const totals = items.reduce(
      (acc, item) => {
        const amountAbs = Math.abs(item.rawAmount ?? item.amount);
        if (item.payType === '1') {
          acc.total += amountAbs;
        } else {
          acc.income += amountAbs;
        }
        return acc;
      },
      { total: 0, income: 0 }
    );

    return {
      date,
      total: totals.total,
      income: totals.income,
      items,
    };
  }, []);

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
  }, [recalculateGroup]);

  const findSubItemById = useCallback((targetId: number): SubItem | undefined => {
    for (const group of data) {
      const matched = group.items.find(item => item.id === targetId);
      if (matched) return matched;
    }
    return undefined;
  }, [data]);

  // 从服务器构建 SubItem
  const buildSubItemFromServer = useCallback((bill: BillDetail): SubItem => {
    const payType = bill.pay_type;
    const amountAbs = parseFloat(String(bill.amount));

    return {
      id: bill.id,
      type: bill.type_name,
      icon: getCategoryIcon(bill.type_name),
      remark: bill.remark,
      amount: payType === '1' ? -amountAbs : amountAbs,
      typeId: bill.type_id,
      date: String(bill.date),
      payType,
      rawAmount: amountAbs,
      localId: bill.client_local_id || undefined, // 关键：从服务端保留 localId，防止被替换后丢失高亮匹配
    };
  }, [getCategoryIcon]);

  const upsertLocalDataItem = useCallback((nextItem: SubItem, matcher: (item: SubItem) => boolean) => {
    setData(prevData => {
      const groups: DailyBillGroup[] = [];

      prevData.forEach(group => {
        const filteredItems = group.items.filter(item => !matcher(item));
        if (filteredItems.length > 0) {
          groups.push(recalculateGroup(group.date, filteredItems));
        }
      });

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
          const aTime = /^\d+$/.test(String(a.date)) ? parseInt(String(a.date), 10) : new Date(String(a.date)).getTime();
          const bTime = /^\d+$/.test(String(b.date)) ? parseInt(String(b.date), 10) : new Date(String(b.date)).getTime();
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
  }, [formatBillDate, recalculateGroup]);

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

  // 重试同步
  // 离线/重试账单补同步成功后，同样触发 streak 打卡与预算轻提醒（均幂等/去重）
  const runPostBillEffectsWithRetryParams = useCallback((retryParams: any) => {
    if (!retryParams?.date) return;
    const d = new Date(retryParams.date);
    if (isNaN(d.getTime())) return;
    const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const info: PostBillInfo = {
      amount: parseFloat(retryParams.amount),
      category: retryParams.type_id,
      categoryName: retryParams.type_name,
      date: dateStr,
      type: String(retryParams.pay_type) === '2' ? '2' : '1',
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
    const retryParamsByLocalId = new Map<string, any>();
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
      deleteBill: (id: number) => deleteBill(id),
    };

    const result = await syncOfflineOps(account, deps, opFilter);

    if (result.syncedAdd.length > 0) {
      let needsRefetchFallback = false;
      result.syncedAdd.forEach(localId => {
        const serverData = addDataByLocalId.get(localId);
        if (serverData) {
          const serverId = serverData.id;
          serverIdByLocalIdRef.current.set(localId, serverId);
          upsertLocalDataItem(
            buildSubItemFromServer(serverData),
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
            buildSubItemFromServer(serverData),
            item => item.id === serverId || item.id === serverData.id
          );
        }
      });
    }

    if (result.syncedDelete.length > 0) {
      const deletedIds = new Set(result.syncedDelete);
      removeDataItems(item => deletedIds.has(item.id));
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

    return { result, addDataByLocalId, updateDataById, retryParamsByLocalId };
  }, [buildSubItemFromServer, fetchBills, removeDataItems, runPostBillEffectsWithRetryParams, upsertLocalDataItem]);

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
    } else if (syncInfo.result.failed.length > 0) {
      showToast('同步失败,请重试');
    }

    if (loadingRef.current) {
      needsRefetchRef.current = true;
    }
  }, [performSyncOfflineOps, showToast, updateLocalBillStatus]);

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
  }, [retryFailedPendingBills]);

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

  // ===== 记账成功轻量 Toast + 撤销 =====
  const [undoToast, setUndoToast] = useState<{
    message: string;
    onUndo: () => void;
    secondary?: { label: string; onPress: () => void };
  } | null>(null);
  const undoToastTimerRef = useRef<NodeJS.Timeout | null>(null);

  const showUndoToast = (
    message: string,
    onUndo: () => void,
    secondary?: { label: string; onPress: () => void }
  ) => {
    if (undoToastTimerRef.current) clearTimeout(undoToastTimerRef.current);
    setUndoToast({ message, onUndo, secondary });
    undoToastTimerRef.current = setTimeout(() => setUndoToast(null), 4000);
  };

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
  }, [performSyncOfflineOps, removeDataItems, showToast]);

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

  const handleBillSubmit = async (billData: BillData) => {
    // 防止重复提交
    if (isSubmitting) return;

    // 取出并清空自动记账事件 id：仅本次由自动记账弹窗进入的新增账单需要 ack
    const autoBillEventId = autoBillEventIdRef.current;
    autoBillEventIdRef.current = undefined;

    // 将日期转换为时间戳（毫秒）
    const timestamp = new Date(billData.date).getTime();
    const params = {
      amount: billData.amount.toFixed(2),
      type_id: billData.category,
      type_name: billData.categoryName,
      date: timestamp,
      pay_type: billData.type,
      remark: billData.remark || ''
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
        await enqueueUpdateOp(account, {
          entityId: String(editingId),
          payload: { ...params, billId: editingId },
        });
        const syncInfo = await performSyncOfflineOps(account);
        const synced = !!syncInfo && syncInfo.result.syncedUpdate.includes(editingId);

        if (synced) {
          const serverData = syncInfo?.updateDataById.get(editingId);
          if (serverData) {
            upsertLocalDataItem(
              buildSubItemFromServer(serverData),
              item => item.id === editingId || item.id === serverData.id
            );
          }
          if (loadingRef.current) {
            needsRefetchRef.current = true;
          }
          showToast('已保存');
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
    const localBill = optimisticAddBill(billData);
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
          runPostBillEffects(billData, showToast);

          if (res.data) {
            const matchedLocalId = res.data.client_local_id || localBill.localId;
            // 避免这里触发重新渲染导致原组件销毁：如果 localId 和原本一致，直接复用
            upsertLocalDataItem(
              buildSubItemFromServer(res.data),
              item => item.localId === matchedLocalId || item.localId === localBill.localId || item.id === serverId
            );
          }
          
          if (loadingRef.current) {
            needsRefetchRef.current = true;
          }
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
        const account = await getActiveAccount();
        const cancelledNow = account ? await isCancelled(account, localBill.localId!) : false;
        if (cancelledNow) return;
        await updateLocalBillStatus(localBill.localId!, 'failed');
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
  const handleDeleteServer = useCallback(async (serverId: number) => {
    const account = await getActiveAccount();
    let opPersisted = false;
    if (account) {
      try {
        await enqueueDeleteOp(account, {
          entityId: String(serverId),
          billId: serverId,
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

  const onRefresh = useCallback(async () => {
    await fetchBills(true);
    await performSyncOfflineOps();
    await fetchBills();
  }, [fetchBills, performSyncOfflineOps]);

  const rowActions = useMemo<BillRowActions>(() => ({
    onDeleteSuccess: onRefresh,
    onDelete: handleDeleteOptimisticBill,
    onDeleteServer: handleDeleteServer,
    onEdit: handleEdit,
    onRetry: handleRetrySync,
  }), [onRefresh, handleDeleteOptimisticBill, handleDeleteServer, handleEdit, handleRetrySync]);

  const renderRow = useCallback(({ item }: { item: BillRow }) => (
    <BillRowItem
      row={item}
      isHighlighted={item.kind === 'item' && item.item.localId === highlightedLocalId}
    />
  ), [highlightedLocalId]);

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
      <Animated.View style={[styles.header, { paddingTop: insets.top + 12 }]} layout={LinearTransition.springify().damping(26).stiffness(260)}>
        <View style={styles.headerRow}>
          <Text style={styles.headerLabel}>总支出：</Text>
          <AnimatedNumber style={styles.headerValue} value={summary.totalExpense} />
          <Text style={styles.headerLabel}>总收入：</Text>
          <AnimatedNumber style={styles.headerValue} value={summary.totalIncome} />
        </View>
        <View style={styles.headerActions}>
          <TouchableOpacity 
            style={styles.headerBtn} 
            onPress={() => {
              setOrderBy(prev => prev === 'ASC' ? 'DESC' : 'ASC');
            }}
          >
            <Text style={styles.headerBtnText}>{orderBy === 'ASC' ? '正序' : '倒序'}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.headerBtn} onPress={() => setShowTypePicker(true)}>
            <Text style={styles.headerBtnText}>
              {selectedTypeId ? categories.find(c => c.id === selectedTypeId)?.name || '全部类型' : '全部类型'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.headerBtn} onPress={() => setShowPicker(true)}>
            <Text style={styles.headerBtnText}>{currentDate}</Text>
          </TouchableOpacity>
        </View>
      </Animated.View>
      {/* 快捷模板：一键记账入口（长按删除） */}
      {templates.length > 0 && (
        <Animated.View
          entering={FadeInDown.duration(250)}
          exiting={FadeOut.duration(200)}
          layout={LinearTransition.springify().damping(26).stiffness(260)}
        >
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.templateBar}
            contentContainerStyle={styles.templateBarContent}
          >
            {templates.map(tpl => (
              <Animated.View
                key={tpl.id}
                style={styles.templateChipWrap}
                entering={FadeIn.duration(200)}
                exiting={FadeOut.duration(150)}
              >
                <TouchableOpacity
                  style={styles.templateChip}
                  onPress={() => handleTemplatePress(tpl)}
                  onLongPress={() => handleTemplateLongPress(tpl)}
                >
                  <CategoryIcon icon={tpl.categoryIcon} size={14} color={theme.colors.primary} />
                  <Text style={styles.templateChipText} numberOfLines={1}>
                    {tpl.name} ¥{tpl.amount.toFixed(2)}
                  </Text>
                </TouchableOpacity>
              </Animated.View>
            ))}
          </ScrollView>
        </Animated.View>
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
                  if (undoToastTimerRef.current) clearTimeout(undoToastTimerRef.current);
                  setUndoToast(null);
                  undoToast.secondary?.onPress();
                }}
              >
                <Text style={styles.undoToastAction}>{undoToast.secondary.label}</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              onPress={() => {
                if (undoToastTimerRef.current) clearTimeout(undoToastTimerRef.current);
                setUndoToast(null);
                undoToast.onUndo();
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
  header: {
    backgroundColor: theme.colors.primary,
    paddingBottom: 14,
    paddingHorizontal: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
    marginBottom: 8
  },
  headerLabel: { color: theme.colors.text.inverse, fontSize: theme.typography.size.md },
  headerValue: { color: theme.colors.text.inverse, fontSize: theme.typography.size.xl, fontWeight: 'bold', marginRight: 24 },

  headerActions: { flexDirection: 'row', justifyContent: 'flex-end' },
  headerBtn: {
    backgroundColor: theme.colors.btn,
    borderRadius: 8,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.xs,
    marginLeft: 8
  },
  headerBtnText: { color: theme.colors.text.inverse, fontSize: theme.typography.size.md },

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
  templateBar: {
    backgroundColor: theme.colors.background.paper,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    flexGrow: 0,
  },
  templateBarContent: {
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  templateChipWrap: {
    flexDirection: 'row',
  },
  templateChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: theme.colors.background.primaryLight,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginRight: 8,
  },
  templateChipText: {
    fontSize: 12,
    color: theme.colors.primary,
    marginLeft: 4,
    maxWidth: 140,
  },
});

export default List;