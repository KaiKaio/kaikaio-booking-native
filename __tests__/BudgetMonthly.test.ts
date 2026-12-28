jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (key: string) =>
        store.has(key) ? store.get(key)! : null
      ),
      setItem: jest.fn(async (key: string, value: string) => {
        store.set(key, value);
      }),
      removeItem: jest.fn(async (key: string) => {
        store.delete(key);
      }),
      getAllKeys: jest.fn(async () => Array.from(store.keys())),
      multiRemove: jest.fn(async (keys: string[]) => {
        keys.forEach(key => store.delete(key));
      }),
      clear: jest.fn(async () => {
        store.clear();
      }),
    },
  };
});

jest.mock('../request', () => ({
  __esModule: true,
  default: jest.fn(),
}));

import request from '../request';
import {
  MonthlyBudgetProgress,
  addMonths,
  buildBudgetHistoryRange,
  deleteMonthlyBudget,
  detectBudgetAlerts,
  fetchBudgetHistory,
  fetchMonthlyConfig,
  fetchMonthlyProgress,
  saveMonthlyBudget,
  toProgressFromMonthly,
} from '../services/budgets';

const mockRequest = request as jest.Mock;

const parseQuery = (url: string): URLSearchParams => {
  const index = url.indexOf('?');
  return new URLSearchParams(index >= 0 ? url.slice(index + 1) : '');
};

describe('月度预算快照接口（issue #47）', () => {
  beforeEach(() => {
    mockRequest.mockReset();
    mockRequest.mockResolvedValue({ code: 200, data: {} });
  });

  it('fetchMonthlyConfig 带 month/timezone/book_id', async () => {
    mockRequest.mockResolvedValueOnce({
      code: 200,
      data: { totalBudget: null, categoryBudgets: [], source: 'config' },
    });

    const result = await fetchMonthlyConfig('2026-12', 3);

    expect(mockRequest).toHaveBeenCalledTimes(1);
    const [url, options] = mockRequest.mock.calls[0];
    expect(url).toContain('/api/budget/monthly?');
    const query = parseQuery(url);
    expect(query.get('month')).toBe('2026-12');
    expect(query.get('timezone')).toBeTruthy();
    expect(query.get('book_id')).toBe('3');
    expect(options).toMatchObject({ method: 'GET', raw: true });
    expect(result).toEqual({ totalBudget: null, categoryBudgets: [], source: 'config' });
  });

  it('fetchMonthlyConfig 非 200 返回 null', async () => {
    mockRequest.mockResolvedValueOnce({ code: 500, data: null });
    expect(await fetchMonthlyConfig('2026-12', 0)).toBeNull();
  });

  it('saveMonthlyBudget 总预算 body 含 month/scope/amount/book_id 且不含 categoryId', async () => {
    mockRequest.mockResolvedValueOnce({ code: 200, data: {} });

    const ok = await saveMonthlyBudget({
      month: '2026-12',
      scope: 'total',
      amount: 100,
      bookId: 3,
    });

    expect(ok).toBe(true);
    const [url, options] = mockRequest.mock.calls[0];
    expect(url).toBe('/api/budget/monthly/save');
    expect(options).toMatchObject({ method: 'POST', raw: true });
    const body = JSON.parse(options.body);
    expect(body).toEqual({ month: '2026-12', scope: 'total', amount: 100, book_id: 3 });
    expect(body).not.toHaveProperty('categoryId');
  });

  it('saveMonthlyBudget 分类预算 body 带 categoryId', async () => {
    mockRequest.mockResolvedValueOnce({ code: 200, data: {} });

    await saveMonthlyBudget({
      month: '2026-12',
      scope: 'category',
      categoryId: 7,
      amount: 300,
      bookId: 2,
    });

    const body = JSON.parse(mockRequest.mock.calls[0][1].body);
    expect(body).toEqual({
      month: '2026-12',
      scope: 'category',
      categoryId: 7,
      amount: 300,
      book_id: 2,
    });
  });

  it('saveMonthlyBudget 非 200 返回 false', async () => {
    mockRequest.mockResolvedValueOnce({ code: 400, data: null });
    expect(
      await saveMonthlyBudget({ month: '2026-12', scope: 'total', amount: 100 })
    ).toBe(false);
  });

  it('deleteMonthlyBudget 请求路径与 body 正确（不带 amount）', async () => {
    mockRequest.mockResolvedValueOnce({ code: 200, data: {} });

    const ok = await deleteMonthlyBudget({
      month: '2026-12',
      scope: 'total',
      bookId: 3,
    });

    expect(ok).toBe(true);
    const [url, options] = mockRequest.mock.calls[0];
    expect(url).toBe('/api/budget/monthly/delete');
    expect(options).toMatchObject({ method: 'POST', raw: true });
    const body = JSON.parse(options.body);
    expect(body).toEqual({ month: '2026-12', scope: 'total', book_id: 3 });
    expect(body).not.toHaveProperty('amount');
    expect(body).not.toHaveProperty('categoryId');
  });

  it('deleteMonthlyBudget 非 200 返回 false', async () => {
    mockRequest.mockResolvedValueOnce({ code: 500, data: null });
    expect(
      await deleteMonthlyBudget({ month: '2026-12', scope: 'category', categoryId: 7 })
    ).toBe(false);
  });

  it('fetchMonthlyProgress 带 month/timezone/book_id', async () => {
    mockRequest.mockResolvedValueOnce({
      code: 200,
      data: { month: '2026-12', source: 'snapshot', totalBudget: null, categoryBudgets: [] },
    });

    const result = await fetchMonthlyProgress('2026-12', 0);

    const [url, options] = mockRequest.mock.calls[0];
    expect(url).toContain('/api/budget/monthly/progress?');
    const query = parseQuery(url);
    expect(query.get('month')).toBe('2026-12');
    expect(query.get('timezone')).toBeTruthy();
    expect(query.get('book_id')).toBe('0');
    expect(options).toMatchObject({ method: 'GET', raw: true });
    expect(result?.source).toBe('snapshot');
  });

  it('fetchMonthlyProgress 非 200 返回 null', async () => {
    mockRequest.mockResolvedValueOnce({ code: 500, data: null });
    expect(await fetchMonthlyProgress('2026-12', 0)).toBeNull();
  });

  it('fetchBudgetHistory 带 startMonth/endMonth/timezone/book_id', async () => {
    mockRequest.mockResolvedValueOnce({ code: 200, data: { months: [] } });

    const result = await fetchBudgetHistory('2026-07', '2026-12', 3);

    const [url, options] = mockRequest.mock.calls[0];
    expect(url).toContain('/api/budget/history?');
    const query = parseQuery(url);
    expect(query.get('startMonth')).toBe('2026-07');
    expect(query.get('endMonth')).toBe('2026-12');
    expect(query.get('timezone')).toBeTruthy();
    expect(query.get('book_id')).toBe('3');
    expect(options).toMatchObject({ method: 'GET', raw: true });
    expect(result).toEqual({ months: [] });
  });

  it('fetchBudgetHistory 非 200 返回 null', async () => {
    mockRequest.mockResolvedValueOnce({ code: 500, data: null });
    expect(await fetchBudgetHistory('2026-07', '2026-12', 0)).toBeNull();
  });
});

describe('月度预算纯函数（issue #47）', () => {
  it('addMonths 跨年正负都正确', () => {
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(addMonths('2025-12', 1)).toBe('2026-01');
    expect(addMonths('2026-12', -11)).toBe('2026-01');
    expect(addMonths('2026-06', 0)).toBe('2026-06');
  });

  it('buildBudgetHistoryRange 以 month 为最后一个月向前取 6 个月', () => {
    expect(buildBudgetHistoryRange('2026-12', 6)).toEqual({
      startMonth: '2026-07',
      endMonth: '2026-12',
    });
    expect(buildBudgetHistoryRange('2026-12')).toEqual({
      startMonth: '2026-07',
      endMonth: '2026-12',
    });
  });

  it('toProgressFromMonthly 映射总预算/分类预算并丢弃 carriedIn', () => {
    const monthly: MonthlyBudgetProgress = {
      month: '2026-12',
      source: 'snapshot',
      totalBudget: {
        amount: 2000,
        carriedIn: 300,
        used: 2200,
        available: -200,
        ratio: 1.1,
      },
      categoryBudgets: [
        { categoryId: 3, categoryName: '餐饮', amount: 800, used: 400, ratio: 0.5 },
      ],
    };

    const progress = toProgressFromMonthly(monthly);

    expect(progress).toEqual({
      month: '2026-12',
      totalBudget: { amount: 2000, used: 2200, ratio: 1.1 },
      categoryBudgets: [
        { categoryId: 3, categoryName: '餐饮', amount: 800, used: 400, ratio: 0.5 },
      ],
    });
    expect(progress.totalBudget).not.toHaveProperty('carriedIn');
    expect(progress.totalBudget).not.toHaveProperty('available');
  });

  it('toProgressFromMonthly totalBudget 为 null 时保留 null', () => {
    const monthly: MonthlyBudgetProgress = {
      month: '2026-12',
      source: 'config',
      totalBudget: null,
      categoryBudgets: [
        { categoryId: 3, categoryName: '餐饮', amount: 800, used: 400, ratio: 0.5 },
      ],
    };

    const progress = toProgressFromMonthly(monthly);

    expect(progress.totalBudget).toBeNull();
    expect(progress.categoryBudgets).toEqual([
      { categoryId: 3, categoryName: '餐饮', amount: 800, used: 400, ratio: 0.5 },
    ]);
  });
});

describe('月度进度串联超支提醒（issue #47）', () => {
  beforeEach(() => {
    mockRequest.mockReset();
  });

  it('fetchMonthlyProgress -> toProgressFromMonthly -> detectBudgetAlerts 产出 over 提醒', async () => {
    mockRequest.mockResolvedValueOnce({
      code: 200,
      data: {
        month: '2026-12',
        source: 'snapshot',
        totalBudget: {
          amount: 1000,
          carriedIn: 200,
          used: 1100,
          available: -100,
          ratio: 1.1,
        },
        categoryBudgets: [],
      },
    });

    const monthly = await fetchMonthlyProgress('2026-12', 0);
    expect(monthly).not.toBeNull();

    const progress = toProgressFromMonthly(monthly!);
    const alerts = detectBudgetAlerts(progress, {});

    expect(alerts).toHaveLength(1);
    expect(alerts[0].level).toBe('over');
    expect(alerts[0].entryKey).toBe('2026-12|total|total');
    expect(alerts[0].message).toContain('本月总预算已超支');
  });
});
