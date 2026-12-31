import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  loadBillListCache,
  loadBillStatisticsCache,
  saveBillListCache,
  saveBillStatisticsCache,
} from '../services/bill';
import {
  clearAllUserBillMonthCaches,
  clearUserCategoriesCache,
  getBillMonthCacheKeyForAccount,
  getBillStatsCacheKeyForAccount,
  getCategoriesCacheKey,
} from '../utils/storage';
import type { DailyBill, StatisticsResponseData } from '../types/bill';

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

const sampleStats: StatisticsResponseData = {
  total_expense: '0',
  total_income: '0',
  total_data: [],
};

describe('BillMonthCacheIsolation', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('账号隔离：alice 写入后 bob 读不到', async () => {
    await saveBillListCache('alice', '2026-12', sampleList, sampleSummary);
    expect(await loadBillListCache('bob', '2026-12')).toBeNull();
  });

  it('同账号同月份 round-trip 数据一致', async () => {
    await saveBillListCache('alice', '2026-12', sampleList, sampleSummary);
    const cached = await loadBillListCache('alice', '2026-12');
    expect(cached).not.toBeNull();
    expect(cached?.month).toBe('2026-12');
    expect(cached?.summary).toEqual(sampleSummary);
    expect(cached?.list).toEqual(sampleList);
  });

  it('clearAllUserBillMonthCaches 清除所有账号与遗留全局 key', async () => {
    await saveBillListCache('alice', '2026-12', sampleList, sampleSummary);
    await saveBillListCache('bob', '2026-12', sampleList, sampleSummary);
    await AsyncStorage.setItem(
      'bills_month_cache_2026-12',
      JSON.stringify({ month: '2026-12', list: [] })
    );

    await clearAllUserBillMonthCaches();

    expect(await loadBillListCache('alice', '2026-12')).toBeNull();
    expect(await loadBillListCache('bob', '2026-12')).toBeNull();
    expect(await AsyncStorage.getItem('bills_month_cache_2026-12')).toBeNull();
  });

  it('account 为空时 save 不写入、load 返回 null', async () => {
    await saveBillListCache('', '2026-12', sampleList, sampleSummary);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    expect(await loadBillListCache('', '2026-12')).toBeNull();
  });

  it('统计缓存独立 key 不污染列表缓存，clearAllUserBillMonthCaches 同时清除统计 key', async () => {
    await saveBillStatisticsCache('alice', '2026-12', sampleStats);
    expect(await loadBillListCache('alice', '2026-12')).toBeNull();
    expect(
      await AsyncStorage.getItem(getBillStatsCacheKeyForAccount('alice', '2026-12'))
    ).not.toBeNull();

    await saveBillListCache('alice', '2026-12', sampleList, sampleSummary);
    const cached = await loadBillListCache('alice', '2026-12');
    expect(cached?.list).toEqual(sampleList);
    expect(cached).not.toBeNull();
    if (cached) {
      expect('statistics' in cached).toBe(false);
    }
    expect(await loadBillStatisticsCache('alice', '2026-12')).toEqual(sampleStats);

    await clearAllUserBillMonthCaches();
    expect(await loadBillListCache('alice', '2026-12')).toBeNull();
    expect(await loadBillStatisticsCache('alice', '2026-12')).toBeNull();
    expect(
      await AsyncStorage.getItem(getBillStatsCacheKeyForAccount('alice', '2026-12'))
    ).toBeNull();
  });

  it('账号缓存 key 格式保持 bills_month_cache_ 前缀以兼容前缀过滤清理', () => {
    const key = getBillMonthCacheKeyForAccount('alice', '2026-12');
    expect(key.startsWith('bills_month_cache_')).toBe(true);
    expect(key).toBe('bills_month_cache_alice:2026-12');
  });

  it('clearUserCategoriesCache 按账号清理并支持全量清理', async () => {
    const aliceKey = getCategoriesCacheKey('alice');
    const bobKey = getCategoriesCacheKey('bob');
    await AsyncStorage.setItem(aliceKey, '["a"]');
    await AsyncStorage.setItem(bobKey, '["b"]');
    await AsyncStorage.setItem('categories_cache', '["legacy"]');

    await clearUserCategoriesCache('alice');
    expect(await AsyncStorage.getItem(aliceKey)).toBeNull();
    expect(await AsyncStorage.getItem(bobKey)).toBe('["b"]');
    expect(await AsyncStorage.getItem('categories_cache')).toBeNull();

    await clearUserCategoriesCache();
    expect(await AsyncStorage.getItem(bobKey)).toBeNull();
  });
});
