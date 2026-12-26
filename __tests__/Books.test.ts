jest.mock('../request', () => ({
  __esModule: true,
  default: jest.fn(),
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import request from '../request';
import {
  DEFAULT_BOOK_ID,
  DEFAULT_BOOK_NAME,
  addBook,
  deleteBook,
  fetchBooks,
  getCurrentBookStorageKey,
  loadCurrentBookId,
  saveCurrentBookId,
  updateBook,
} from '../services/books';
import {
  fetchMonthBillsPaged,
  getBillList,
  getBillStatistics,
  getMonthList,
  loadBillMonthCache,
  moveBillToBook,
  saveBillMonthCache,
} from '../services/bill';
import {
  deleteBudget,
  fetchBudgetList,
  fetchBudgetProgress,
  getBudgetListCacheKey,
  getBudgetProgressCacheKey,
  saveBudget,
  saveBudgetProgressCache,
  loadBudgetProgressCache,
} from '../services/budgets';
import { optimisticAddBill } from '../utils/billListUtils';

const mockRequest = request as jest.Mock;

describe('账本管理接口（services/books，issue #28）', () => {
  beforeEach(() => {
    mockRequest.mockReset();
    mockRequest.mockResolvedValue({ code: 200, data: {} });
  });

  afterAll(async () => {
    await AsyncStorage.clear();
  });

  it('fetchBooks 合成默认账本在头部并过滤服务端 id=0 项', async () => {
    mockRequest.mockResolvedValueOnce({
      code: 200,
      data: [
        { id: 3, name: '旅行' },
        { id: 0, name: '服务端默认' },
        { id: 5, name: '家庭' },
      ],
    });

    const list = await fetchBooks();

    expect(mockRequest).toHaveBeenCalledWith('/api/books/list', { method: 'GET', raw: true });
    expect(list).toEqual([
      { id: DEFAULT_BOOK_ID, name: DEFAULT_BOOK_NAME },
      { id: 3, name: '旅行' },
      { id: 5, name: '家庭' },
    ]);
  });

  it('add/update/delete 按契约传 body，delete 解析 movedBills/deleted', async () => {
    await addBook('旅行');
    expect(mockRequest).toHaveBeenCalledWith('/api/books/add', {
      method: 'POST',
      body: JSON.stringify({ name: '旅行' }),
    });

    await updateBook(3, '韩国旅行');
    expect(mockRequest).toHaveBeenCalledWith('/api/books/update', {
      method: 'POST',
      body: JSON.stringify({ id: 3, name: '韩国旅行' }),
    });

    mockRequest.mockResolvedValueOnce({ code: 200, data: { movedBills: 4, deleted: 1 } });
    const result = await deleteBook(3);
    expect(mockRequest).toHaveBeenCalledWith('/api/books/delete', {
      method: 'POST',
      body: JSON.stringify({ id: 3 }),
    });
    expect(result).toEqual({ movedBills: 4, deleted: 1 });
  });

  it('当前选中账本按账号持久化隔离，非法值回退默认账本', async () => {
    await saveCurrentBookId('alice', 3);
    expect(getCurrentBookStorageKey('alice')).toBe('current_book_user:alice');
    expect(await loadCurrentBookId('alice')).toBe(3);
    expect(await loadCurrentBookId('bob')).toBe(DEFAULT_BOOK_ID);

    await saveCurrentBookId('bob', 0);
    expect(await loadCurrentBookId('bob')).toBe(DEFAULT_BOOK_ID);
  });
});

describe('账单接口透传 book_id（issue #28）', () => {
  beforeEach(() => {
    mockRequest.mockReset();
  });

  it('查询类接口在 query 中带上 book_id', async () => {
    mockRequest.mockResolvedValueOnce({
      code: 200,
      data: { list: [], totalExpense: 0, totalIncome: 0, totalPage: 1 },
    });
    await getBillList({ start: '2026-12-01 00:00:00', end: '2026-12-31 23:59:59', book_id: 3 });
    expect(mockRequest.mock.calls[0][0]).toContain('/api/bill/list?');
    expect(mockRequest.mock.calls[0][0]).toContain('book_id=3');

    mockRequest.mockResolvedValueOnce({
      code: 200,
      data: { list: [], totalExpense: 0, totalIncome: 0, totalPage: 1 },
    });
    await fetchMonthBillsPaged({
      start: '2026-12-01 00:00:00',
      end: '2026-12-31 23:59:59',
      book_id: 2,
    });
    expect(mockRequest.mock.calls[1][0]).toContain('book_id=2');
    expect(mockRequest.mock.calls[1][1]).toMatchObject({ method: 'GET', raw: true });

    mockRequest.mockResolvedValueOnce({
      code: 200,
      data: { total_expense: '0', total_income: '0', total_data: [] },
    });
    await getBillStatistics('2026-12-01 00:00:00', '2026-12-31 23:59:59', 4);
    expect(mockRequest.mock.calls[2][0]).toContain('/api/bill/data?');
    expect(mockRequest.mock.calls[2][0]).toContain('book_id=4');

    mockRequest.mockResolvedValueOnce({ code: 200, data: [] });
    await getMonthList(undefined, 5);
    expect(mockRequest.mock.calls[3][0]).toContain('/api/bill/getMonthList?');
    expect(mockRequest.mock.calls[3][0]).toContain('book_id=5');
  });

  it('未传 book_id 时默认带 book_id=0（默认账本）', async () => {
    mockRequest.mockResolvedValueOnce({
      code: 200,
      data: { list: [], totalExpense: 0, totalIncome: 0, totalPage: 1 },
    });
    await getBillList({ start: 'a', end: 'b' });
    expect(mockRequest.mock.calls[0][0]).toContain('book_id=0');
  });

  it('moveBillToBook 以 { id, book_id } 调用 POST /api/bill/moveBook', async () => {
    mockRequest.mockResolvedValueOnce({ code: 200, data: { id: 9, book_id: 3 } });
    await moveBillToBook(9, 3);
    expect(mockRequest).toHaveBeenCalledWith('/api/bill/moveBook', {
      method: 'POST',
      body: JSON.stringify({ id: 9, book_id: 3 }),
    });
  });

  it('新增账单带 book_id，未传时后端按 0 处理', async () => {
    mockRequest.mockResolvedValueOnce({ code: 200, data: null });
    const { addBill } = require('../services/bill');
    await addBill({
      amount: '12.00',
      type_id: 1,
      type_name: '餐饮',
      date: 1,
      pay_type: '1',
      book_id: 3,
    });
    expect(JSON.parse(mockRequest.mock.calls[0][1].body)).toMatchObject({ book_id: 3 });
  });
});

describe('预算接口与缓存按 book_id 隔离（issue #28）', () => {
  beforeEach(() => {
    mockRequest.mockReset();
    mockRequest.mockResolvedValue({ code: 200, data: {} });
  });

  it('预算查询带 book_id，保存/删除 body 带 book_id', async () => {
    await fetchBudgetList(2);
    expect(mockRequest.mock.calls[0][0]).toBe('/api/budget/list?book_id=2');
    expect(mockRequest.mock.calls[0][1]).toMatchObject({ method: 'GET', raw: true });

    mockRequest.mockClear();
    await fetchBudgetProgress('2026-12', 2);
    expect(mockRequest.mock.calls[0][0]).toContain('/api/budget/progress?');
    expect(mockRequest.mock.calls[0][0]).toContain('book_id=2');

    mockRequest.mockClear();
    await saveBudget({ scope: 'total', amount: 100, bookId: 2 });
    expect(JSON.parse(mockRequest.mock.calls[0][1].body)).toEqual({
      scope: 'total',
      amount: 100,
      book_id: 2,
    });

    mockRequest.mockClear();
    await deleteBudget({ scope: 'category', categoryId: 7, bookId: 3 });
    expect(JSON.parse(mockRequest.mock.calls[0][1].body)).toEqual({
      scope: 'category',
      categoryId: 7,
      book_id: 3,
    });
  });

  it('账单月缓存与预算进度缓存按 book_id 隔离，默认账本保留旧 key 格式', async () => {
    await AsyncStorage.clear();
    await saveBillMonthCache('alice', '2026-12', [], { totalExpense: 0, totalIncome: 0 }, 3);
    expect(await loadBillMonthCache('alice', '2026-12', 0)).toBeNull();
    expect(await loadBillMonthCache('alice', '2026-12', 3)).not.toBeNull();

    await saveBillMonthCache('alice', '2026-12', [], { totalExpense: 0, totalIncome: 0 });
    expect(await AsyncStorage.getItem('bills_month_cache_alice:2026-12')).not.toBeNull();
    expect(await AsyncStorage.getItem('bills_month_cache_alice:3:2026-12')).not.toBeNull();

    expect(getBudgetListCacheKey('alice')).toBe('budget_list_cache_user:alice');
    expect(getBudgetListCacheKey('alice', 3)).toBe('budget_list_cache_user:alice:book:3');
    expect(getBudgetProgressCacheKey('alice', '2026-12')).toBe('budget_progress_cache_user:alice:2026-12');
    expect(getBudgetProgressCacheKey('alice', '2026-12', 3)).toBe(
      'budget_progress_cache_user:alice:book:3:2026-12'
    );

    const progress = {
      month: '2026-12',
      totalBudget: { amount: 100, used: 10, ratio: 0.1 },
      categoryBudgets: [],
    };
    await saveBudgetProgressCache('alice', progress, 3);
    expect(await loadBudgetProgressCache('alice', '2026-12', 0)).toBeNull();
    expect(await loadBudgetProgressCache('alice', '2026-12', 3)).toEqual(progress);
  });
});

describe('乐观新增账单携带 book_id', () => {
  it('optimisticAddBill 传入 bookId 时写入 retryParams.book_id 与 bookId', () => {
    const item = optimisticAddBill(
      {
        amount: 12.5,
        category: 7,
        categoryName: '餐饮',
        date: '2026-12-24',
        remark: '午饭',
        type: '1',
      },
      [{ id: 7, name: '餐饮', icon: '🍔', type: '1', user_id: 'u1' }],
      () => 'icon',
      3
    );
    expect(item.bookId).toBe(3);
    expect(item.retryParams?.book_id).toBe(3);
  });
});
