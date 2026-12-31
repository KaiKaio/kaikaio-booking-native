import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

jest.mock('../components/Composition', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('../components/MonthSelector', () => ({
  __esModule: true,
  default: () => null,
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
  fetchMonthlyProgress,
  loadBudgetProgressCache,
  saveBudgetProgressCache,
} from '../services/budgets';

const mockFetchMonthlyProgress = fetchMonthlyProgress as jest.Mock;
const mockFetchBudgetProgress = fetchBudgetProgress as jest.Mock;
const mockLoadBudgetProgressCache = loadBudgetProgressCache as jest.Mock;
const mockSaveBudgetProgressCache = saveBudgetProgressCache as jest.Mock;
const mockGetBillStatistics = getBillStatistics as jest.Mock;
const mockLoadBillStatisticsCache = loadBillStatisticsCache as jest.Mock;
const mockSaveBillStatisticsCache = saveBillStatisticsCache as jest.Mock;

const currentMonthStr = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
};

async function flush() {
  await act(async () => {
    await new Promise(resolve => setImmediate(resolve));
  });
}

async function renderStatistics() {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<Statistics />);
  });
  await flush();
  await flush();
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

describe('Statistics 月度预算接入（issue #47）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetBillStatistics.mockResolvedValue({
      code: 200,
      data: { total_expense: '0', total_income: '0', total_data: [] },
    });
    mockLoadBillStatisticsCache.mockResolvedValue(null);
    mockSaveBillStatisticsCache.mockResolvedValue(undefined);
    mockSaveBudgetProgressCache.mockResolvedValue(undefined);
    mockLoadBudgetProgressCache.mockResolvedValue(null);
  });

  it('优先请求月度接口并展示月度快照进度', async () => {
    const month = currentMonthStr();
    mockFetchMonthlyProgress.mockResolvedValueOnce({
      month,
      source: 'snapshot',
      totalBudget: {
        amount: 1000,
        carriedIn: 200,
        used: 500,
        available: 700,
        ratio: 0.5,
      },
      categoryBudgets: [],
    });

    const renderer = await renderStatistics();

    // #63：页面发起请求时追加 AbortSignal 作为第 3 参，契约随竞态保护扩展
    expect(mockFetchMonthlyProgress).toHaveBeenCalledWith(month, 0, expect.any(AbortSignal));
    expect(mockFetchBudgetProgress).not.toHaveBeenCalled();
    expect(hasText(renderer, '¥500.00 / ¥1000.00')).toBe(true);
    expect(hasText(renderer, '上月结余滚入 ￥200.00')).toBe(true);
    expect(hasText(renderer, '默认配置')).toBe(false);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('月度接口失败时回退旧接口并提示默认配置', async () => {
    const month = currentMonthStr();
    mockFetchMonthlyProgress.mockResolvedValueOnce(null);
    mockFetchBudgetProgress.mockResolvedValueOnce({
      month,
      totalBudget: { amount: 800, used: 200, ratio: 0.25 },
      categoryBudgets: [],
    });

    const renderer = await renderStatistics();

    // #63：页面发起请求时追加 AbortSignal 作为第 3 参，契约随竞态保护扩展
    expect(mockFetchMonthlyProgress).toHaveBeenCalledWith(month, 0, expect.any(AbortSignal));
    expect(mockFetchBudgetProgress).toHaveBeenCalledWith(month, 0, expect.any(AbortSignal));
    expect(hasText(renderer, '¥200.00 / ¥800.00')).toBe(true);
    expect(hasText(renderer, '（默认配置）')).toBe(true);
    expect(hasText(renderer, '尚未保存本月预算快照')).toBe(true);

    await act(async () => {
      renderer.unmount();
    });
  });
});
