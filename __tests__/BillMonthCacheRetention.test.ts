import AsyncStorage from '@react-native-async-storage/async-storage';
import request from '../request';
import { loadBillMonthCache, saveBillMonthCache } from '../services/bill';
import { deleteBook } from '../services/books';
import {
  ACTIVE_ACCOUNT_STORAGE_KEY,
  clearBookBillMonthCaches,
  getBillMonthCacheKeyForAccount,
  pruneAccountBillMonthCaches,
} from '../utils/storage';
import type { DailyBill } from '../types/bill';

jest.mock('../request', () => ({ __esModule: true, default: jest.fn() }));

const mockedRequest = request as jest.MockedFunction<typeof request>;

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

const sampleList: DailyBill[] = [
  {
    date: '2026-12-01',
    bills: [
      {
        id: 1,
        pay_type: 1,
        amount: 12.5,
        date: '2026-12-01',
        type_id: 1,
        type_name: '餐饮',
        remark: '午饭',
        create_time: '2026-12-01 12:00:00',
      },
    ],
  },
];

const sampleSummary = { totalExpense: 12.5, totalIncome: 0 };

const months2025 = [
  '2025-01',
  '2025-02',
  '2025-03',
  '2025-04',
  '2025-05',
  '2025-06',
  '2025-07',
  '2025-08',
  '2025-09',
  '2025-10',
  '2025-11',
  '2025-12',
];

const save = (
  account: string,
  month: string,
  bookId: number = 0
) => saveBillMonthCache(account, month, sampleList, sampleSummary, bookId);

const accountCacheKeys = async (account: string) =>
  (await AsyncStorage.getAllKeys())
    .filter(key => key.startsWith(`bills_month_cache_${account}:`))
    .sort();

describe('BillMonthCacheRetention', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    mockedRequest.mockReset();
  });

  it('每账本 12 个月上限：保存 13 个月淘汰最早的月份', async () => {
    const months = [...months2025, '2026-01'];
    for (const month of months) {
      await save('alice', month);
    }

    const keys = await accountCacheKeys('alice');
    expect(keys).toHaveLength(12);
    expect(keys).toEqual(
      months
        .slice(1)
        .map(month => getBillMonthCacheKeyForAccount('alice', month))
        .sort()
    );
    expect(
      await AsyncStorage.getItem(getBillMonthCacheKeyForAccount('alice', '2025-01'))
    ).toBeNull();
    expect(await loadBillMonthCache('alice', '2025-01')).toBeNull();
    expect(await loadBillMonthCache('alice', '2026-01')).not.toBeNull();
  });

  it('本次写入受保护：旧月份本次写入不被淘汰，下次写入再淘汰', async () => {
    for (const month of months2025) {
      await save('alice', month);
    }
    expect(await accountCacheKeys('alice')).toHaveLength(12);

    await save('alice', '2024-05');
    expect(await loadBillMonthCache('alice', '2024-05')).not.toBeNull();
    expect(await accountCacheKeys('alice')).toHaveLength(12);
    expect(await loadBillMonthCache('alice', '2025-01')).toBeNull();
    expect(await loadBillMonthCache('alice', '2025-02')).not.toBeNull();

    await save('alice', '2026-01');
    expect(await loadBillMonthCache('alice', '2024-05')).toBeNull();
    expect(await accountCacheKeys('alice')).toHaveLength(12);
    expect(await loadBillMonthCache('alice', '2025-02')).not.toBeNull();
  });

  it('同账号不同账本互不挤占', async () => {
    for (const month of months2025) {
      await save('alice', month, 0);
      await save('alice', month, 3);
    }

    await save('alice', '2026-01', 3);

    const keys = await AsyncStorage.getAllKeys();
    const book0Keys = keys.filter(
      key =>
        key.startsWith('bills_month_cache_alice:') &&
        key.split(':').length === 2
    );
    expect(book0Keys.sort()).toEqual(
      months2025
        .map(month => getBillMonthCacheKeyForAccount('alice', month, 0))
        .sort()
    );

    const book3Keys = keys
      .filter(key => key.startsWith('bills_month_cache_alice:3:'))
      .sort();
    expect(book3Keys).toHaveLength(12);
    expect(book3Keys).toEqual(
      [...months2025.slice(1), '2026-01']
        .map(month => getBillMonthCacheKeyForAccount('alice', month, 3))
        .sort()
    );
    expect(await loadBillMonthCache('alice', '2025-01', 3)).toBeNull();
  });

  it('不同账号互不影响', async () => {
    for (const month of months2025) {
      await save('alice', month);
      await save('bob', month);
    }

    await save('bob', '2026-01');

    const aliceKeys = await accountCacheKeys('alice');
    expect(aliceKeys).toEqual(
      months2025
        .map(month => getBillMonthCacheKeyForAccount('alice', month))
        .sort()
    );
    expect(await loadBillMonthCache('alice', '2025-01')).not.toBeNull();

    const bobKeys = await accountCacheKeys('bob');
    expect(bobKeys).toHaveLength(12);
    expect(await loadBillMonthCache('bob', '2025-01')).toBeNull();
    expect(await loadBillMonthCache('bob', '2026-01')).not.toBeNull();
  });

  it('clearBookBillMonthCaches 只清理指定账号指定账本', async () => {
    await save('alice', '2025-01', 3);
    await save('alice', '2025-02', 3);
    await save('alice', '2025-01', 5);
    await save('alice', '2025-01', 0);
    await save('bob', '2025-01', 3);

    await clearBookBillMonthCaches('alice', 3);

    const keys = await AsyncStorage.getAllKeys();
    expect(keys).not.toContain(getBillMonthCacheKeyForAccount('alice', '2025-01', 3));
    expect(keys).not.toContain(getBillMonthCacheKeyForAccount('alice', '2025-02', 3));
    expect(keys).toContain(getBillMonthCacheKeyForAccount('alice', '2025-01', 5));
    expect(keys).toContain(getBillMonthCacheKeyForAccount('alice', '2025-01', 0));
    expect(keys).toContain(getBillMonthCacheKeyForAccount('bob', '2025-01', 3));
  });

  it('pruneAccountBillMonthCaches 跳过遗留全局 key 与未知格式 key', async () => {
    const legacyKey = 'bills_month_cache_2026-12';
    const unknownKey = 'bills_month_cache_alice:weird';
    const badMonthKey = 'bills_month_cache_alice:3:2026';
    await AsyncStorage.setItem(legacyKey, '{}');
    await AsyncStorage.setItem(unknownKey, '{}');
    await AsyncStorage.setItem(badMonthKey, '{}');
    for (const month of months2025) {
      await save('alice', month, 3);
    }

    await pruneAccountBillMonthCaches('alice');

    const keys = await AsyncStorage.getAllKeys();
    expect(keys).toContain(legacyKey);
    expect(keys).toContain(unknownKey);
    expect(keys).toContain(badMonthKey);
    expect(keys.filter(key => key.startsWith('bills_month_cache_alice:3:'))).toHaveLength(13);
  });

  it('deleteBook 成功后清理该账本月度缓存', async () => {
    await AsyncStorage.setItem(ACTIVE_ACCOUNT_STORAGE_KEY, 'alice');
    await save('alice', '2025-01', 3);
    await save('alice', '2025-02', 3);
    await save('alice', '2025-01', 5);
    mockedRequest.mockResolvedValueOnce({
      code: 200,
      data: { movedBills: 0, deleted: 1 },
    });

    const result = await deleteBook(3);

    expect(result).toEqual({ movedBills: 0, deleted: 1 });
    const keys = await AsyncStorage.getAllKeys();
    expect(keys).not.toContain(getBillMonthCacheKeyForAccount('alice', '2025-01', 3));
    expect(keys).not.toContain(getBillMonthCacheKeyForAccount('alice', '2025-02', 3));
    expect(keys).toContain(getBillMonthCacheKeyForAccount('alice', '2025-01', 5));
  });

  it('deleteBook 请求失败时不清缓存并保持抛错', async () => {
    await AsyncStorage.setItem(ACTIVE_ACCOUNT_STORAGE_KEY, 'alice');
    await save('alice', '2025-01', 3);
    mockedRequest.mockRejectedValueOnce(new Error('network error'));

    await expect(deleteBook(3)).rejects.toThrow('network error');

    expect(
      await AsyncStorage.getItem(getBillMonthCacheKeyForAccount('alice', '2025-01', 3))
    ).not.toBeNull();
  });
});
