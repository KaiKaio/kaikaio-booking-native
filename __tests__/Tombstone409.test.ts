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

import {
  ApiBusinessError,
  getApiBusinessErrorCode,
  isApiBusinessErrorCode,
} from '../request';
import { addBill } from '../services/bill';
import { enqueuePendingBill } from '../utils/pendingBillQueue';
import { useRecurringBillRunner } from '../hooks/useRecurringBillRunner';
import {
  RecurringBill,
  advanceCycle,
  getPendingConfirmsKey,
  getRecurringBillsKey,
  loadPendingConfirms,
  loadRecurringBills,
  parseDateStr,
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

describe('409 墓碑业务错误识别', () => {
  it('getApiBusinessErrorCode / isApiBusinessErrorCode 兼容实例与同形对象', () => {
    const err = new ApiBusinessError(409, '账单已删除，不能重新创建');

    expect(getApiBusinessErrorCode(err)).toBe(409);
    expect(getApiBusinessErrorCode({ name: 'ApiBusinessError', code: 409 })).toBe(409);
    expect(getApiBusinessErrorCode(new Error('普通错误'))).toBeNull();
    expect(getApiBusinessErrorCode(null)).toBeNull();

    expect(isApiBusinessErrorCode(err, 409)).toBe(true);
    expect(isApiBusinessErrorCode({ name: 'ApiBusinessError', code: 409 }, 409)).toBe(true);
    expect(isApiBusinessErrorCode(err, 500)).toBe(false);
    expect(isApiBusinessErrorCode(new Error('普通错误'), 409)).toBe(false);
  });
});

describe('loadPendingConfirms 持久化', () => {
  const account = 'tester';

  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('能读回 status 为 tombstoned 的条目', async () => {
    const entries = [
      {
        billId: 'r1',
        dueDate: '2026-01-01',
        status: 'tombstoned',
        updatedAt: 123,
      },
      {
        billId: 'r2',
        dueDate: '2026-01-01',
        status: 'pending',
        updatedAt: 124,
      },
    ];
    await AsyncStorage.setItem(getPendingConfirmsKey(account), JSON.stringify(entries));

    expect(await loadPendingConfirms(account)).toEqual(entries);
  });
});

describe('周期账单 runner：409 墓碑', () => {
  const account = 'tester';
  let latestRunner: ReturnType<typeof useRecurringBillRunner> | null = null;

  const RunnerHarness = () => {
    latestRunner = useRecurringBillRunner();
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
    latestRunner = null;
  });

  it('静默模式命中 409：不入队、落盘 tombstoned 并推进 nextDueDate', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const today = todayStr();
    const bill = makeRecurringBill({
      id: 'r1',
      startDate: today,
      nextDueDate: today,
      mode: 'silent',
    });
    await AsyncStorage.setItem(getRecurringBillsKey(account), JSON.stringify([bill]));
    mockAddBill.mockRejectedValue(new ApiBusinessError(409, '账单已删除，不能重新创建'));

    const renderer = await renderRunner();

    expect(mockAddBill).toHaveBeenCalledTimes(1);
    expect(mockEnqueuePendingBill).not.toHaveBeenCalled();

    const bills = await loadRecurringBills(account);
    expect(bills[0].nextDueDate).toBe(
      advanceCycle(today, 'monthly', parseDateStr(today)?.getDate())
    );

    const entries = await loadPendingConfirms(account);
    expect(entries).toEqual([
      {
        billId: 'r1',
        dueDate: today,
        status: 'tombstoned',
        updatedAt: expect.any(Number),
      },
    ]);

    warnSpy.mockRestore();
    await act(async () => {
      renderer.unmount();
    });
  });

  it('确认模式命中 409：不入队、条目落为 tombstoned 并推进 nextDueDate', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const today = todayStr();
    const bill = makeRecurringBill({
      id: 'r1',
      startDate: today,
      nextDueDate: today,
      mode: 'confirm',
    });
    await AsyncStorage.setItem(getRecurringBillsKey(account), JSON.stringify([bill]));
    mockAddBill.mockRejectedValue(new ApiBusinessError(409, '账单已删除，不能重新创建'));

    const renderer = await renderRunner();
    if (!latestRunner) {
      throw new Error('runner hook not rendered');
    }
    const runner = latestRunner;
    expect(runner.pendingConfirms).toHaveLength(1);
    expect(mockAddBill).not.toHaveBeenCalled();

    await act(async () => {
      await runner.confirmAll();
    });

    expect(mockAddBill).toHaveBeenCalledTimes(1);
    expect(mockEnqueuePendingBill).not.toHaveBeenCalled();

    const entries = await loadPendingConfirms(account);
    expect(entries).toEqual([
      {
        billId: 'r1',
        dueDate: today,
        status: 'tombstoned',
        updatedAt: expect.any(Number),
      },
    ]);

    const bills = await loadRecurringBills(account);
    expect(bills[0].nextDueDate).toBe(
      advanceCycle(today, 'monthly', parseDateStr(today)?.getDate())
    );

    warnSpy.mockRestore();
    await act(async () => {
      renderer.unmount();
    });
  });
});
