import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('../services/bill', () => ({
  addBill: jest.fn(),
}));

jest.mock('../utils/storage', () => ({
  getActiveAccount: jest.fn(async () => 'tester'),
}));

jest.mock('../utils/pendingBillQueue', () => ({
  enqueuePendingBill: jest.fn(async () => {}),
}));

jest.mock('../utils/refreshBus', () => ({
  billRefreshBus: { notify: jest.fn() },
}));

import { addBill } from '../services/bill';
import { enqueuePendingBill } from '../utils/pendingBillQueue';
import { useRecurringBillRunner } from '../hooks/useRecurringBillRunner';
import {
  RecurringBill,
  buildAddBillParams,
  getRecurringBillsKey,
  loadRecurringBills,
  resolveRecurringBookId,
  todayStr,
} from '../services/recurringBills';

const mockAddBill = addBill as jest.Mock;
const mockEnqueuePendingBill = enqueuePendingBill as jest.Mock;

const makeRecurringBill = (overrides: Partial<RecurringBill> = {}): RecurringBill => ({
  id: 'r1',
  name: '房租',
  amount: 2000,
  categoryId: 5,
  categoryName: '居住',
  type: '1',
  cycle: 'monthly',
  startDate: '2026-01-01',
  mode: 'silent',
  paused: false,
  nextDueDate: '2026-01-01',
  createdAt: 0,
  ...overrides,
});

describe('周期账单：账本归一化（resolveRecurringBookId）', () => {
  it('合法非负整数原样返回，非法值回退默认账本 0', () => {
    expect(resolveRecurringBookId({ bookId: 3 })).toBe(3);
    expect(resolveRecurringBookId({ bookId: 0 })).toBe(0);
    expect(resolveRecurringBookId({})).toBe(0);
    expect(resolveRecurringBookId({ bookId: undefined })).toBe(0);
    expect(resolveRecurringBookId({ bookId: -1 })).toBe(0);
    expect(resolveRecurringBookId({ bookId: NaN })).toBe(0);
    expect(resolveRecurringBookId({ bookId: 3.5 })).toBe(0);
  });
});

describe('周期账单：记账参数携带 book_id', () => {
  it('配置 bookId 为 3 时 params.book_id 为 3', () => {
    const params = buildAddBillParams(makeRecurringBill({ bookId: 3 }), '2026-08-01');
    expect(params.book_id).toBe(3);
  });

  it('bookId 缺省时 book_id 为 0（兼容旧配置）', () => {
    const params = buildAddBillParams(makeRecurringBill(), '2026-08-01');
    expect(params.book_id).toBe(0);
  });

  it('非法 bookId（负数/NaN/小数）回退为 0', () => {
    expect(buildAddBillParams(makeRecurringBill({ bookId: -2 }), '2026-08-01').book_id).toBe(0);
    expect(buildAddBillParams(makeRecurringBill({ bookId: NaN }), '2026-08-01').book_id).toBe(0);
    expect(buildAddBillParams(makeRecurringBill({ bookId: 1.5 }), '2026-08-01').book_id).toBe(0);
  });
});

describe('周期账单：加载时归一化 bookId', () => {
  const account = 'tester';

  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('旧配置无 bookId 补 0，有 bookId 的保留，未知字段不丢', async () => {
    await AsyncStorage.setItem(
      getRecurringBillsKey(account),
      JSON.stringify([
        { ...makeRecurringBill({ id: 'old' }), legacyExtra: 'keep-me' },
        makeRecurringBill({ id: 'new', bookId: 3 }),
      ])
    );

    const bills = await loadRecurringBills(account);
    expect(bills).toHaveLength(2);
    expect(bills[0].bookId).toBe(0);
    expect((bills[0] as RecurringBill & { legacyExtra?: string }).legacyExtra).toBe('keep-me');
    expect(bills[1].bookId).toBe(3);
  });

  it('解析失败或非数组仍返回空列表', async () => {
    await AsyncStorage.setItem(getRecurringBillsKey(account), 'not-json');
    expect(await loadRecurringBills(account)).toEqual([]);

    await AsyncStorage.setItem(getRecurringBillsKey(account), JSON.stringify({ id: 'r1' }));
    expect(await loadRecurringBills(account)).toEqual([]);
  });
});

describe('周期账单 runner：生成账单携带账本', () => {
  const account = 'tester';

  const RunnerHarness = () => {
    useRecurringBillRunner();
    return null;
  };

  async function flush() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
    });
  }

  async function renderRunner() {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(RunnerHarness));
    });
    await flush();
    return renderer;
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
  });

  it('静默生成时 addBill 参数含 book_id，client_local_id 含账本维度', async () => {
    const today = todayStr();
    const bill = makeRecurringBill({
      id: 'r1',
      bookId: 3,
      startDate: today,
      nextDueDate: today,
      mode: 'silent',
    });
    await AsyncStorage.setItem(getRecurringBillsKey(account), JSON.stringify([bill]));
    mockAddBill.mockResolvedValue({ code: 200, data: null });

    const renderer = await renderRunner();

    expect(mockAddBill).toHaveBeenCalledTimes(1);
    const payload = mockAddBill.mock.calls[0][0];
    expect(payload.book_id).toBe(3);
    expect(payload.client_local_id).toBe(`recurring_r1_3_${today}`);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('旧配置无 bookId 时按默认账本 0 生成，离线入队项也带 bookId', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const today = todayStr();
    const bill = makeRecurringBill({
      id: 'r1',
      startDate: today,
      nextDueDate: today,
      mode: 'silent',
    });
    await AsyncStorage.setItem(getRecurringBillsKey(account), JSON.stringify([bill]));
    mockAddBill.mockRejectedValue(new Error('NETWORK_UNAVAILABLE'));

    const renderer = await renderRunner();

    expect(mockAddBill).toHaveBeenCalledTimes(1);
    expect(mockAddBill.mock.calls[0][0].book_id).toBe(0);
    expect(mockEnqueuePendingBill).toHaveBeenCalledTimes(1);
    const queued = mockEnqueuePendingBill.mock.calls[0][1];
    expect(queued.bookId).toBe(0);
    expect(queued.localId).toBe(`recurring_r1_0_${today}`);
    expect(queued.retryParams.book_id).toBe(0);
    expect(queued.retryParams.client_local_id).toBe(`recurring_r1_0_${today}`);

    errorSpy.mockRestore();
    await act(async () => {
      renderer.unmount();
    });
  });
});
