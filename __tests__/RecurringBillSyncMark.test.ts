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
import { useRecurringBillRunner } from '../hooks/useRecurringBillRunner';
import {
  RecurringBill,
  advanceCycle,
  getRecurringBillsKey,
  parseDateStr,
  todayStr,
  upsertRecurringBill,
} from '../services/recurringBills';

const mockAddBill = addBill as jest.Mock;

const account = 'tester';
const DIRTY_KEY = `config_sync_dirty_user:${account}`;
const DIRTY_VER_KEY = `config_sync_dirty_ver_user:${account}`;
const META_KEY = `config_sync_meta_user:${account}`;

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

async function expectSyncMarked(billId: string) {
  expect(await AsyncStorage.getItem(DIRTY_KEY)).toBe('true');
  const dirtyVer = Number(await AsyncStorage.getItem(DIRTY_VER_KEY));
  expect(dirtyVer).toBeGreaterThanOrEqual(1);
  const metaRaw = await AsyncStorage.getItem(META_KEY);
  expect(metaRaw).not.toBeNull();
  const meta = JSON.parse(metaRaw!);
  expect(meta[`recurring_bill:${billId}`]).toBeDefined();
}

describe('周期账单推进 nextDueDate 标记配置变更', () => {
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

  async function unmountRunner(renderer: TestRenderer.ReactTestRenderer) {
    await act(async () => {
      renderer.unmount();
    });
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    latestRunner = null;
    mockAddBill.mockResolvedValue({ code: 200 });
  });

  it('静默模式：run() 推进 monthly 账单 nextDueDate 并置位 dirty/version/meta', async () => {
    const today = todayStr();
    const bill = makeRecurringBill({
      id: 'r1',
      mode: 'silent',
      startDate: today,
      nextDueDate: today,
    });
    await AsyncStorage.setItem(getRecurringBillsKey(account), JSON.stringify([bill]));

    const renderer = await renderRunner();

    const expectedNext = advanceCycle(today, 'monthly', parseDateStr(today)?.getDate());
    const raw = await AsyncStorage.getItem(`recurring_bills_user:${account}`);
    expect(raw).not.toBeNull();
    const saved = JSON.parse(raw!);
    expect(saved[0].nextDueDate).toBe(expectedNext);
    await expectSyncMarked('r1');

    await unmountRunner(renderer);
  });

  it('确认模式 confirmAll：确认后推进 nextDueDate 并置位 dirty/version/meta', async () => {
    const today = todayStr();
    const bill = makeRecurringBill({
      id: 'r1',
      mode: 'confirm',
      startDate: today,
      nextDueDate: today,
    });
    await AsyncStorage.setItem(getRecurringBillsKey(account), JSON.stringify([bill]));

    const renderer = await renderRunner();
    expect(latestRunner).not.toBeNull();
    expect(latestRunner!.pendingConfirms).toHaveLength(1);

    await act(async () => {
      await latestRunner!.confirmAll();
    });
    await flush();

    const expectedNext = advanceCycle(today, 'monthly', parseDateStr(today)?.getDate());
    const raw = await AsyncStorage.getItem(`recurring_bills_user:${account}`);
    const saved = JSON.parse(raw!);
    expect(saved[0].nextDueDate).toBe(expectedNext);
    await expectSyncMarked('r1');

    await unmountRunner(renderer);
  });

  it('确认模式 skipAll：跳过后推进 nextDueDate 并置位 dirty/version/meta', async () => {
    const today = todayStr();
    const bill = makeRecurringBill({
      id: 'r1',
      mode: 'confirm',
      startDate: today,
      nextDueDate: today,
    });
    await AsyncStorage.setItem(getRecurringBillsKey(account), JSON.stringify([bill]));

    const renderer = await renderRunner();
    expect(latestRunner).not.toBeNull();
    expect(latestRunner!.pendingConfirms).toHaveLength(1);

    await act(async () => {
      await latestRunner!.skipAll();
    });
    await flush();

    const expectedNext = advanceCycle(today, 'monthly', parseDateStr(today)?.getDate());
    const raw = await AsyncStorage.getItem(`recurring_bills_user:${account}`);
    const saved = JSON.parse(raw!);
    expect(saved[0].nextDueDate).toBe(expectedNext);
    await expectSyncMarked('r1');

    await unmountRunner(renderer);
  });

  it('回归：upsertRecurringBill 单条保存仍置位 dirty/version/meta', async () => {
    const today = todayStr();
    const bill = makeRecurringBill({
      id: 'r1',
      mode: 'confirm',
      startDate: today,
      nextDueDate: today,
    });
    await upsertRecurringBill(account, bill);

    const expectedNext = advanceCycle(today, 'monthly', parseDateStr(today)?.getDate());
    await upsertRecurringBill(account, { ...bill, nextDueDate: expectedNext });

    const raw = await AsyncStorage.getItem(`recurring_bills_user:${account}`);
    const saved = JSON.parse(raw!);
    expect(saved).toHaveLength(1);
    expect(saved[0].nextDueDate).toBe(expectedNext);
    await expectSyncMarked('r1');
  });
});
