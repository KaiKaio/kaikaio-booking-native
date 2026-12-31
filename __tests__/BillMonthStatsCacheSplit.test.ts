import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  loadBillListCache,
  loadBillStatisticsCache,
  saveBillListCache,
  saveBillStatisticsCache,
} from '../services/bill';
import {
  getBillMonthCacheKeyForAccount,
  getBillStatsCacheKeyForAccount,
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

const list: DailyBill[] = [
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

const summary = { totalExpense: 12.5, totalIncome: 0 };

const stats: StatisticsResponseData = {
  total_expense: '12.50',
  total_income: '0',
  total_data: [],
};

describe('BillMonthStatsCacheSplit', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('Case A: 先写统计缓存再写列表缓存，统计缓存不被列表刷新清掉', async () => {
    await saveBillStatisticsCache('alice', '2026-12', stats);
    await saveBillListCache('alice', '2026-12', list, summary);

    expect(await loadBillStatisticsCache('alice', '2026-12')).toEqual(stats);
  });

  it('Case B: 先写列表缓存再写统计缓存，列表与 summary 保持不变', async () => {
    await saveBillListCache('alice', '2026-12', list, summary);
    await saveBillStatisticsCache('alice', '2026-12', stats);

    const cached = await loadBillListCache('alice', '2026-12');
    expect(cached).not.toBeNull();
    expect(cached?.month).toBe('2026-12');
    expect(cached?.list).toEqual(list);
    expect(cached?.summary).toEqual(summary);
    if (cached) {
      expect('statistics' in cached).toBe(false);
    }
  });

  it('Case C: 旧整对象缓存中的 statistics 迁移到独立统计 key，旧 key 去掉 statistics 保留 list', async () => {
    const legacyStats: StatisticsResponseData = {
      total_expense: '9',
      total_income: '0',
      total_data: [],
    };
    const legacyKey = getBillMonthCacheKeyForAccount('alice', '2026-12');
    await AsyncStorage.setItem(
      legacyKey,
      JSON.stringify({
        month: '2026-12',
        list,
        summary,
        statistics: legacyStats,
        updatedAt: 1700000000000,
      })
    );

    await saveBillListCache('alice', '2026-12', list, summary);

    expect(await loadBillStatisticsCache('alice', '2026-12')).toEqual(legacyStats);
    expect(await AsyncStorage.getItem(getBillStatsCacheKeyForAccount('alice', '2026-12'))).not.toBeNull();

    const rawAfter = await AsyncStorage.getItem(legacyKey);
    expect(rawAfter).not.toBeNull();
    const parsed = JSON.parse(rawAfter!) as { list?: DailyBill[]; statistics?: unknown };
    expect(parsed.statistics).toBeUndefined();
    expect('statistics' in parsed).toBe(false);
    expect(parsed.list).toEqual(list);

    const loadedList = await loadBillListCache('alice', '2026-12');
    expect(loadedList?.list).toEqual(list);
    expect(loadedList?.summary).toEqual(summary);
  });

  it('Case D: 统计缓存按 bookId 隔离，bookId 3 与默认账本 0 互不串数据', async () => {
    const book3Stats: StatisticsResponseData = {
      total_expense: '30',
      total_income: '3',
      total_data: [],
    };

    await saveBillStatisticsCache('alice', '2026-12', book3Stats, 3);
    expect(await loadBillStatisticsCache('alice', '2026-12', 3)).toEqual(book3Stats);
    expect(await loadBillStatisticsCache('alice', '2026-12', 0)).toBeNull();

    await saveBillStatisticsCache('alice', '2026-12', stats, 0);
    expect(await loadBillStatisticsCache('alice', '2026-12', 0)).toEqual(stats);
    expect(await loadBillStatisticsCache('alice', '2026-12', 3)).toEqual(book3Stats);
  });
});
