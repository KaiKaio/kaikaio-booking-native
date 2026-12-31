import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

let mockMonthChange!: (month: string) => void;

jest.mock('../components/Composition', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('../components/MonthSelector', () => ({
  __esModule: true,
  default: (props: any) => {
    mockMonthChange = props.onCurrentMonthChange;
    return null;
  },
}));

jest.mock('../context/BookContext', () => ({
  useBook: () => ({ currentBookId: 0, currentBookName: '默认账本' }),
}));

jest.mock('../utils/storage', () => ({
  getActiveAccount: jest.fn(async () => 'alice'),
}));

jest.mock('../services/bill', () => ({
  getBillStatistics: jest.fn(),
  loadBillStatisticsCache: jest.fn(),
  saveBillStatisticsCache: jest.fn(),
}));

jest.mock('../services/bookkeepingStreak', () => ({
  isMotivationEnabled: jest.fn(async () => false),
  loadStreakWithCache: jest.fn(async () => null),
}));

jest.mock('../services/budgets', () => ({
  BUDGET_WARN_RATIO: 0.8,
  fetchMonthlyProgress: jest.fn(),
  fetchBudgetProgress: jest.fn(),
  loadBudgetProgressCache: jest.fn(),
  saveBudgetProgressCache: jest.fn(),
  fetchBudgetHistory: jest.fn(),
  buildBudgetHistoryRange: jest.fn(() => ({
    startMonth: '2026-07',
    endMonth: '2026-12',
  })),
  toProgressFromMonthly: (monthly: any) => ({
    month: monthly.month,
    totalBudget: monthly.totalBudget
      ? {
          amount: monthly.totalBudget.amount,
          used: monthly.totalBudget.used,
          ratio: monthly.totalBudget.ratio,
        }
      : null,
    categoryBudgets: monthly.categoryBudgets || [],
  }),
}));

import Statistics from '../pages/Statistics';
import { getBillStatistics, loadBillStatisticsCache, saveBillStatisticsCache } from '../services/bill';
import {
  fetchBudgetProgress,
  fetchBudgetHistory,
  fetchMonthlyProgress,
  loadBudgetProgressCache,
  saveBudgetProgressCache,
} from '../services/budgets';

const mockFetchMonthlyProgress = fetchMonthlyProgress as jest.Mock;
const mockFetchBudgetProgress = fetchBudgetProgress as jest.Mock;
const mockFetchBudgetHistory = fetchBudgetHistory as jest.Mock;
const mockLoadBudgetProgressCache = loadBudgetProgressCache as jest.Mock;
const mockSaveBudgetProgressCache = saveBudgetProgressCache as jest.Mock;
const mockGetBillStatistics = getBillStatistics as jest.Mock;
const mockLoadBillStatisticsCache = loadBillStatisticsCache as jest.Mock;
const mockSaveBillStatisticsCache = saveBillStatisticsCache as jest.Mock;

const currentMonthStr = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush() {
  await act(async () => {
    await new Promise(resolve => setImmediate(resolve));
  });
}

async function flushSeveral(times = 4) {
  for (let i = 0; i < times; i += 1) {
    await flush();
  }
}

async function renderStatistics() {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<Statistics />);
  });
  await flushSeveral();
  return renderer;
}

function childrenText(children: any): string {
  if (typeof children === 'string' || typeof children === 'number') {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map(childrenText).join('');
  }
  return '';
}

function hasText(renderer: TestRenderer.ReactTestRenderer, label: string): boolean {
  return (
    renderer.root.findAll(
      (n: any) => n.props && childrenText(n.props.children).includes(label)
    ).length > 0
  );
}

describe('Statistics 切月请求竞态保护（issue #63）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetBillStatistics.mockReset();
    mockGetBillStatistics.mockResolvedValue({
      code: 200,
      data: { total_expense: '0', total_income: '0', total_data: [] },
    });
    mockFetchMonthlyProgress.mockReset();
    mockFetchMonthlyProgress.mockResolvedValue(null);
    mockLoadBillStatisticsCache.mockResolvedValue(null);
    mockSaveBillStatisticsCache.mockResolvedValue(undefined);
    mockFetchBudgetProgress.mockResolvedValue(null);
    mockLoadBudgetProgressCache.mockResolvedValue(null);
    mockSaveBudgetProgressCache.mockResolvedValue(undefined);
    mockFetchBudgetHistory.mockResolvedValue(null);
  });

  it('用例 1：旧月份统计响应后返回不覆盖新月份数据', async () => {
    const monthA = currentMonthStr();
    const deferredA = deferred<any>();
    const deferredB = deferred<any>();
    mockGetBillStatistics
      .mockReturnValueOnce(deferredA.promise)
      .mockReturnValueOnce(deferredB.promise);

    const renderer = await renderStatistics();
    expect(mockGetBillStatistics).toHaveBeenCalledTimes(1);
    expect(mockGetBillStatistics.mock.calls[0][0]).toContain(`${monthA}-01`);

    await act(async () => {
      mockMonthChange('2025-11');
    });
    await flushSeveral();
    expect(mockGetBillStatistics).toHaveBeenCalledTimes(2);

    deferredB.resolve({
      code: 200,
      data: { total_expense: '200.00', total_income: '0', total_data: [] },
    });
    await flushSeveral();

    deferredA.resolve({
      code: 200,
      data: { total_expense: '100.00', total_income: '0', total_data: [] },
    });
    await flushSeveral();

    expect(hasText(renderer, '¥200.00')).toBe(true);
    expect(hasText(renderer, '¥100.00')).toBe(false);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('用例 2：旧月份预算进度响应后返回不覆盖新月份预算进度', async () => {
    const monthA = currentMonthStr();
    const deferredA = deferred<any>();
    const deferredB = deferred<any>();
    mockFetchMonthlyProgress
      .mockReturnValueOnce(deferredA.promise)
      .mockReturnValueOnce(deferredB.promise);

    const renderer = await renderStatistics();
    expect(mockFetchMonthlyProgress).toHaveBeenCalledTimes(1);

    await act(async () => {
      mockMonthChange('2025-11');
    });
    await flushSeveral();
    expect(mockFetchMonthlyProgress).toHaveBeenCalledTimes(2);

    deferredB.resolve({
      month: '2025-11',
      source: 'snapshot',
      totalBudget: { amount: 1000, carriedIn: 0, used: 500, available: 500, ratio: 0.5 },
      categoryBudgets: [],
    });
    await flushSeveral();

    deferredA.resolve({
      month: monthA,
      source: 'snapshot',
      totalBudget: { amount: 1000, carriedIn: 0, used: 100, available: 900, ratio: 0.1 },
      categoryBudgets: [],
    });
    await flushSeveral();

    expect(hasText(renderer, '¥500.00 / ¥1000.00')).toBe(true);
    expect(hasText(renderer, '¥100.00 / ¥1000.00')).toBe(false);
    // 陈旧请求不得进入月度接口失败后的回退链
    expect(mockFetchBudgetProgress).not.toHaveBeenCalled();

    await act(async () => {
      renderer.unmount();
    });
  });

  it('用例 3：切月时上一个统计请求的 signal 被 abort，新请求 signal 未 abort', async () => {
    const deferredA = deferred<any>();
    const deferredB = deferred<any>();
    mockGetBillStatistics
      .mockReturnValueOnce(deferredA.promise)
      .mockReturnValueOnce(deferredB.promise);

    const renderer = await renderStatistics();
    expect(mockGetBillStatistics).toHaveBeenCalledTimes(1);

    await act(async () => {
      mockMonthChange('2025-11');
    });
    await flushSeveral();
    expect(mockGetBillStatistics).toHaveBeenCalledTimes(2);

    const firstSignal = mockGetBillStatistics.mock.calls[0][3] as AbortSignal;
    const secondSignal = mockGetBillStatistics.mock.calls[1][3] as AbortSignal;

    expect(firstSignal).toBeInstanceOf(AbortSignal);
    expect(firstSignal.aborted).toBe(true);
    expect(secondSignal).toBeInstanceOf(AbortSignal);
    expect(secondSignal.aborted).toBe(false);

    deferredB.resolve({
      code: 200,
      data: { total_expense: '0', total_income: '0', total_data: [] },
    });
    deferredA.resolve({
      code: 200,
      data: { total_expense: '0', total_income: '0', total_data: [] },
    });
    await flushSeveral();

    await act(async () => {
      renderer.unmount();
    });
  });
});
