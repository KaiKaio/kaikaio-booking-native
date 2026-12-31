import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  RefreshControl,
  TouchableOpacity,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getBillStatistics, loadBillMonthCache, saveBillMonthCache } from '../services/bill';
import { StatisticsResponseData } from '../types/bill';
import Composition from '../components/Composition';
import MonthSelector from '../components/MonthSelector';
import { theme } from '../theme';
import { getActiveAccount } from '../utils/storage';
import {
  StreakData,
  isMotivationEnabled,
  loadStreakWithCache,
} from '../services/bookkeepingStreak';
import {
  BUDGET_WARN_RATIO,
  BudgetHistoryData,
  BudgetProgressData,
  buildBudgetHistoryRange,
  fetchBudgetHistory,
  fetchBudgetProgress,
  fetchMonthlyProgress,
  loadBudgetProgressCache,
  saveBudgetProgressCache,
  toProgressFromMonthly,
} from '../services/budgets';
import { useBook } from '../context/BookContext';

// 预算进度条颜色：正常 / 接近上限（≥80%）/ 超支
const budgetBarColor = (ratio: number) => {
  if (ratio >= 1) return '#E53935';
  if (ratio >= BUDGET_WARN_RATIO) return '#F5A623';
  return theme.colors.primary;
};

// 单条预算进度（总预算与分类预算复用）
const BudgetProgressRow: React.FC<{
  label: string;
  amount: number;
  used: number;
  ratio: number;
}> = ({ label, amount, used, ratio }) => {
  const percent = Math.min(ratio, 1);
  return (
    <View style={styles.budgetRow}>
      <View style={styles.budgetRowHeader}>
        <Text style={styles.budgetLabel}>{label}</Text>
        <Text style={[styles.budgetValue, ratio >= 1 && styles.budgetValueOver]}>
          ¥{used.toFixed(2)} / ¥{amount.toFixed(2)}
        </Text>
      </View>
      <View style={styles.budgetTrack}>
        <View
          style={[
            styles.budgetFill,
            { width: `${percent * 100}%`, backgroundColor: budgetBarColor(ratio) },
          ]}
        />
      </View>
    </View>
  );
};

const Statistics = () => {
  const insets = useSafeAreaInsets();
  const { currentBookId, currentBookName } = useBook();
  const [currentMonth, setCurrentMonth] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [data, setData] = useState<StatisticsResponseData | null>(null);
  const [dataState, setDataState] = useState<'online' | 'offline-cached' | 'empty' | 'error'>('online');
  // P3：连续记账天数（激励开关开启时展示）
  const [streak, setStreak] = useState<StreakData | null>(null);
  // P3：当月预算进度（未设置任何预算时为 null）
  const [budgetProgress, setBudgetProgress] = useState<BudgetProgressData | null>(null);
  // issue #47：预算数据来源（snapshot = 月度快照，config = 默认配置回退）
  const [budgetSource, setBudgetSource] = useState<'snapshot' | 'config' | null>(null);
  // issue #47：总预算上月结余滚入（仅显示用，不并入旧 BudgetProgressData）
  const [monthlyTotalCarriedIn, setMonthlyTotalCarriedIn] = useState<number | null>(null);
  // issue #47：近 6 个月达成率折叠区
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [budgetHistory, setBudgetHistory] = useState<BudgetHistoryData | null>(null);
  // 统计链请求序列号与在途取消器：独立于预算进度链，避免互相误 abort
  const statsSeqRef = useRef(0);
  const statsAbortRef = useRef<AbortController | null>(null);
  // 预算进度链请求序列号与在途取消器
  const budgetSeqRef = useRef(0);
  const budgetAbortRef = useRef<AbortController | null>(null);

  // 拉取 streak（服务端权威，本地缓存兑底）
  const loadStreak = React.useCallback(async () => {
    const account = await getActiveAccount();
    if (!account) return;
    if (!(await isMotivationEnabled(account))) {
      setStreak(null);
      return;
    }
    const result = await loadStreakWithCache(account);
    setStreak(result);
  }, []);

  // 拉取指定月份的预算进度（优先月度接口，失败回退旧接口/本地缓存，按当前账本隔离）
  const loadBudgetProgress = React.useCallback(async (month: string) => {
    // 新请求发起时取消上一个在途预算进度请求，并用序列号保证只有最新请求能写 UI
    budgetAbortRef.current?.abort();
    const controller = new AbortController();
    budgetAbortRef.current = controller;
    const seq = ++budgetSeqRef.current;
    const isStale = () => seq !== budgetSeqRef.current || controller.signal.aborted;

    const account = await getActiveAccount();
    if (!account || isStale()) return;
    const monthly = await fetchMonthlyProgress(month, currentBookId, controller.signal);
    // abort 会让 fetchMonthlyProgress catch 后返回 null，必须先拦截再进入回退链
    if (isStale()) return;
    if (monthly) {
      const progress = toProgressFromMonthly(monthly);
      await saveBudgetProgressCache(account, progress, currentBookId);
      if (isStale()) return;
      const hasBudget = !!monthly.totalBudget || monthly.categoryBudgets.length > 0;
      setBudgetProgress(hasBudget ? progress : null);
      setBudgetSource(monthly.source);
      setMonthlyTotalCarriedIn(monthly.totalBudget?.carriedIn ?? null);
      return;
    }
    let progress = await fetchBudgetProgress(month, currentBookId, controller.signal);
    if (isStale()) return;
    if (progress) {
      await saveBudgetProgressCache(account, progress, currentBookId);
      if (isStale()) return;
      setBudgetSource('config');
    } else {
      progress = await loadBudgetProgressCache(account, month, currentBookId);
      if (isStale()) return;
      setBudgetSource(null);
    }
    if (isStale()) return;
    setMonthlyTotalCarriedIn(null);
    const hasBudget =
      !!progress && (!!progress.totalBudget || progress.categoryBudgets.length > 0);
    setBudgetProgress(hasBudget ? progress : null);
  }, [currentBookId]);

  // issue #47：加载近 count 个月预算达成率
  const loadBudgetHistory = React.useCallback(async (month: string) => {
    setHistoryLoading(true);
    const { startMonth, endMonth } = buildBudgetHistoryRange(month, 6);
    const history = await fetchBudgetHistory(startMonth, endMonth, currentBookId);
    setBudgetHistory(history);
    setHistoryLoading(false);
  }, [currentBookId]);

  const handleToggleHistory = React.useCallback(() => {
    const next = !historyExpanded;
    setHistoryExpanded(next);
    if (next) {
      loadBudgetHistory(currentMonth);
    }
  }, [historyExpanded, currentMonth, loadBudgetHistory]);

  const fetchData = React.useCallback(async (monthToFetch: string, isRefresh = false) => {
    // 新请求发起时取消上一个在途统计请求，并用序列号保证只有最新请求能写 UI/缓存
    statsAbortRef.current?.abort();
    const controller = new AbortController();
    statsAbortRef.current = controller;
    const seq = ++statsSeqRef.current;
    const isStale = () => seq !== statsSeqRef.current || controller.signal.aborted;

    const account = await getActiveAccount();
    if (isStale()) return;
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }

    let hasCache = false;
    let finalDataState: 'online' | 'offline-cached' | 'empty' | 'error' = 'online';

    try {
      const monthCache = account ? await loadBillMonthCache(account, monthToFetch, currentBookId) : null;
      if (isStale()) return;
      if (monthCache && monthCache.statistics) {
        hasCache = true;
        setData(monthCache.statistics);
        finalDataState = monthCache.statistics.total_data.length === 0 ? 'empty' : 'offline-cached';
      }

      // monthToFetch 格式为 YYYY-MM
      const [year, month] = monthToFetch.split('-');
      const lastDay = new Date(parseInt(year, 10), parseInt(month, 10), 0).getDate();
      const start = `${year}-${month}-01 00:00:00`;
      const end = `${year}-${month}-${lastDay} 23:59:59`;

      const res = await getBillStatistics(start, end, currentBookId, controller.signal);
      if (isStale()) return;
      if (res.code === 200) {
        setData(res.data);
        finalDataState = res.data.total_data.length === 0 ? 'empty' : 'online';

        // 缓存统计数据（按当前账本隔离）
        if (account) {
          const currentCache = await loadBillMonthCache(account, monthToFetch, currentBookId);
          if (isStale()) return;
          await saveBillMonthCache(
            account,
            monthToFetch,
            currentCache?.list || [],
            currentCache?.summary || { totalExpense: 0, totalIncome: 0 },
            currentBookId,
            res.data
          );
        }
      } else if (!hasCache) {
        finalDataState = 'error';
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : '';
      const isAbortedError = errorMessage === 'REQUEST_TIMEOUT' && controller.signal.aborted;
      if (!isAbortedError && !isStale()) {
        console.error('Fetch statistics failed', error);
        if (!hasCache) {
          finalDataState = 'error';
        }
      }
    } finally {
      if (statsAbortRef.current === controller) {
        statsAbortRef.current = null;
      }
      const stale = isStale();
      if (!stale) {
        setDataState(finalDataState);
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [currentBookId]);

  useEffect(() => {
    // 切换账本后清空旧账本数据，避免闪烁旧账本统计/预算
    setData(null);
    setBudgetProgress(null);
    setBudgetSource(null);
    setMonthlyTotalCarriedIn(null);
    setBudgetHistory(null);
    setHistoryExpanded(false);
    setHistoryLoading(false);
    fetchData(currentMonth);
    loadStreak();
    loadBudgetProgress(currentMonth);
  }, [currentMonth, currentBookId, fetchData, loadStreak, loadBudgetProgress]);

  // 卸载时取消统计与预算进度在途请求
  useEffect(() => {
    return () => {
      statsAbortRef.current?.abort();
      budgetAbortRef.current?.abort();
    };
  }, []);

  const handleRefresh = React.useCallback(() => {
    fetchData(currentMonth, true);
    loadStreak();
    loadBudgetProgress(currentMonth);
  }, [currentMonth, fetchData, loadStreak, loadBudgetProgress]);

  const renderHeader = () => {
    return (
      <View style={styles.header}>
        <Text style={styles.bookName}>账本：{currentBookName}</Text>
        <Text style={styles.headerTitle}>共支出</Text>
        <Text style={styles.totalExpense}>
          ¥{data?.total_expense || '0.00'}
        </Text>
        <Text style={styles.totalIncome}>
          共收入¥{data?.total_income || '0.00'}
        </Text>
        {!!streak && streak.currentStreak > 0 && (
          <Text style={styles.streakText}>
            🔥 已连续记账 {streak.currentStreak} 天
            {streak.longestStreak > streak.currentStreak
              ? ` · 最长 ${streak.longestStreak} 天`
              : ''}
          </Text>
        )}
      </View>
    );
  };



  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      {renderHeader()}
      <MonthSelector 
        currentMonth={currentMonth} 
        onCurrentMonthChange={setCurrentMonth} 
        bookId={currentBookId}
      />

      {dataState === 'offline-cached' && (
        <View style={styles.offlineBanner}>
          <Text style={styles.offlineText}>当前离线，展示缓存统计</Text>
        </View>
      )}

      {dataState === 'error' && !loading && (
        <View style={styles.offlineBanner}>
          <Text style={styles.offlineText}>统计加载失败，请稍后重试</Text>
        </View>
      )}

      {/* P3：预算进度卡片（设置了预算才展示，接近上限变色预警） */}
      {!!budgetProgress && (
        <View style={styles.budgetCard}>
          <View style={styles.budgetCardHeader}>
            <Text style={styles.budgetCardTitle}>{budgetProgress.month} 预算</Text>
            {budgetSource === 'config' && (
              <Text style={styles.budgetSourceHint}>（默认配置）</Text>
            )}
          </View>
          {budgetProgress.totalBudget && (
            <BudgetProgressRow
              label="总预算"
              amount={budgetProgress.totalBudget.amount}
              used={budgetProgress.totalBudget.used}
              ratio={budgetProgress.totalBudget.ratio}
            />
          )}
          {monthlyTotalCarriedIn !== null && monthlyTotalCarriedIn > 0 && (
            <Text style={styles.carriedInText}>
              上月结余滚入 ￥{monthlyTotalCarriedIn.toFixed(2)}
            </Text>
          )}
          {budgetProgress.categoryBudgets.map(item => (
            <BudgetProgressRow
              key={item.categoryId}
              label={item.categoryName}
              amount={item.amount}
              used={item.used}
              ratio={item.ratio}
            />
          ))}
          {budgetSource !== 'snapshot' && (
            <Text style={styles.budgetConfigHint}>
              尚未保存本月预算快照，可在「个性化 → 月度预算」保存（当前显示默认配置）
            </Text>
          )}
          <TouchableOpacity
            style={styles.historyToggle}
            activeOpacity={0.7}
            onPress={handleToggleHistory}
          >
            <Text style={styles.historyToggleText}>近 6 个月达成率</Text>
            <Text style={styles.historyToggleIcon}>{historyExpanded ? '▲' : '▼'}</Text>
          </TouchableOpacity>
          {historyExpanded && (
            <View style={styles.historySection}>
              {historyLoading ? (
                <ActivityIndicator size="small" color={theme.colors.primary} />
              ) : !budgetHistory || budgetHistory.months.length === 0 ? (
                <Text style={styles.historyEmpty}>暂无历史数据</Text>
              ) : (
                budgetHistory.months.map(item => (
                  <View key={item.month} style={styles.historyRow}>
                    {item.budgetAmount <= 0 ? (
                      <Text style={styles.historyText}>{item.month}  未设预算</Text>
                    ) : (
                      <>
                        <Text style={styles.historyText}>
                          {item.month}  ￥{item.expense.toFixed(2)} / ￥{item.budgetAmount.toFixed(2)}
                        </Text>
                        <Text
                          style={[
                            styles.historyRatio,
                            { color: budgetBarColor(item.achievementRatio) },
                          ]}
                        >
                          达成率 {Math.round(item.achievementRatio * 100)}%
                        </Text>
                      </>
                    )}
                  </View>
                ))
              )}
            </View>
          )}
        </View>
      )}
      
      <View style={styles.content}>
        {loading ? (
          <ActivityIndicator size="large" color={theme.colors.primary} style={styles.loader} />
        ) : (
          <ScrollView 
            style={styles.detailsScroll}
            contentContainerStyle={{ paddingBottom: insets.bottom + 40 }}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={handleRefresh}
                colors={[theme.colors.primary]}
                tintColor={theme.colors.primary}
              />
            }
          >
            <Composition data={data?.total_data || []} />
            <View style={styles.spacer} />
          </ScrollView>
        )}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background.default,
  },
  header: {
    alignItems: 'center',
    paddingVertical: theme.spacing.lg,
    backgroundColor: theme.colors.background.paper,
    marginHorizontal: theme.spacing.md,
    marginTop: theme.spacing.lg,
    borderRadius: theme.spacing.radius.md,
    shadowColor: theme.colors.shadow,
    shadowOffset: {
      width: 0,
      height: 2,
    },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 5,
  },
  bookName: {
    fontSize: theme.typography.size.xs,
    color: theme.colors.text.placeholder,
    marginBottom: 4,
  },
  headerTitle: {
    fontSize: theme.typography.size.md,
    color: theme.colors.primary,
    marginBottom: theme.spacing.sm,
    fontWeight: theme.typography.weight.medium,
  },
  totalExpense: {
    fontSize: theme.typography.size.display,
    fontWeight: theme.typography.weight.bold,
    color: theme.colors.primary,
    marginBottom: theme.spacing.sm,
  },
  totalIncome: {
    fontSize: theme.typography.size.md,
    color: theme.colors.text.placeholder,
  },
  streakText: {
    marginTop: theme.spacing.sm,
    fontSize: theme.typography.size.sm,
    color: theme.colors.text.secondary,
    fontWeight: theme.typography.weight.medium,
  },
  budgetCard: {
    marginHorizontal: theme.spacing.md,
    marginBottom: theme.spacing.sm,
    backgroundColor: theme.colors.background.paper,
    borderRadius: theme.spacing.radius.md,
    padding: theme.spacing.md,
    shadowColor: theme.colors.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 3,
  },
  budgetCardHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
  },
  budgetCardTitle: {
    fontSize: theme.typography.size.md,
    fontWeight: theme.typography.weight.medium,
    color: theme.colors.text.primary,
    marginBottom: theme.spacing.sm,
  },
  budgetSourceHint: {
    fontSize: theme.typography.size.xs,
    color: theme.colors.text.placeholder,
    marginLeft: 4,
  },
  carriedInText: {
    fontSize: theme.typography.size.xs,
    color: theme.colors.text.placeholder,
    marginTop: -theme.spacing.xs,
    marginBottom: theme.spacing.sm,
  },
  budgetConfigHint: {
    fontSize: theme.typography.size.xs,
    color: theme.colors.text.placeholder,
    lineHeight: 16,
  },
  historyToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: theme.spacing.sm,
    paddingTop: theme.spacing.sm,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  historyToggleText: {
    fontSize: theme.typography.size.sm,
    fontWeight: theme.typography.weight.medium,
    color: theme.colors.text.secondary,
  },
  historyToggleIcon: {
    fontSize: theme.typography.size.xs,
    color: theme.colors.text.placeholder,
  },
  historySection: {
    marginTop: theme.spacing.sm,
  },
  historyEmpty: {
    fontSize: theme.typography.size.sm,
    color: theme.colors.text.placeholder,
  },
  historyRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
  },
  historyText: {
    fontSize: theme.typography.size.sm,
    color: theme.colors.text.secondary,
  },
  historyRatio: {
    fontSize: theme.typography.size.sm,
    fontWeight: theme.typography.weight.medium,
  },
  budgetRow: {
    marginBottom: theme.spacing.sm,
  },
  budgetRowHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  budgetLabel: {
    fontSize: theme.typography.size.sm,
    color: theme.colors.text.secondary,
  },
  budgetValue: {
    fontSize: theme.typography.size.sm,
    color: theme.colors.text.secondary,
  },
  budgetValueOver: {
    color: '#E53935',
    fontWeight: theme.typography.weight.medium,
  },
  budgetTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: theme.colors.background.neutral,
    overflow: 'hidden',
  },
  budgetFill: {
    height: 6,
    borderRadius: 3,
  },
  offlineBanner: {
    marginHorizontal: theme.spacing.md,
    marginBottom: theme.spacing.sm,
    backgroundColor: '#FFF4E5',
    borderRadius: theme.spacing.radius.sm,
    paddingVertical: theme.spacing.sm,
    alignItems: 'center',
  },
  offlineText: {
    color: '#8A4B00',
    fontSize: theme.typography.size.sm,
    fontWeight: theme.typography.weight.medium,
  },
  content: {
    flex: 1,
    backgroundColor: theme.colors.background.default,
  },
  detailsScroll: {
    flex: 1,
  },
  loader: {
    marginTop: theme.spacing.xl,
  },
  spacer: {
    height: theme.spacing.xl,
  },
});

export default Statistics;