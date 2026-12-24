import { computeSummaryFromGroups, mergePendingBillsIntoGroups } from '../utils/listSummary';
import type { DailyBillGroup, SubItem } from '../components/BillGroupItem';

const formatBillDate = (s: string) => s;

const makeItem = (overrides: Partial<SubItem> = {}): SubItem => ({
  id: 1,
  type: '餐饮',
  icon: '',
  remark: '',
  amount: -100,
  typeId: 1,
  date: '2026-12-01',
  payType: '1',
  rawAmount: 100,
  ...overrides,
});

const serverGroups: DailyBillGroup[] = [
  {
    date: '2026-12-01',
    total: 100,
    income: 20,
    items: [
      makeItem({ id: 1, date: '2026-12-01', payType: '1', amount: -100, rawAmount: 100 }),
      makeItem({ id: 2, date: '2026-12-01', payType: '2', amount: 20, rawAmount: 20, type: '工资' }),
    ],
  },
  {
    date: '2026-12-02',
    total: 50,
    income: 0,
    items: [
      makeItem({ id: 3, date: '2026-12-02', payType: '1', amount: -50, rawAmount: 50 }),
    ],
  },
];

describe('ListSummaryPending', () => {
  it('computeSummaryFromGroups 空数组返回零值，并分别累加支出/收入', () => {
    expect(computeSummaryFromGroups([])).toEqual({ totalExpense: 0, totalIncome: 0 });
    expect(computeSummaryFromGroups(serverGroups)).toEqual({ totalExpense: 150, totalIncome: 20 });
  });

  it('列表统计包含 failed 待同步支出账单（issue #16）', () => {
    const pending: SubItem = makeItem({
      id: 0,
      localId: 'local-pending-1',
      syncStatus: 'failed',
      payType: '1',
      rawAmount: 30,
      amount: -30,
      date: '2026-12-05',
      typeId: 1,
    });

    const merged = mergePendingBillsIntoGroups(
      serverGroups,
      [pending],
      new Set(),
      '2026-12',
      'DESC',
      null,
      formatBillDate
    );

    const summary = computeSummaryFromGroups(merged);
    expect(summary.totalExpense).toBe(180);
    expect(summary.totalIncome).toBe(20);

    const mergedItems = merged.flatMap(group => group.items);
    expect(mergedItems.find(item => item.localId === 'local-pending-1')).toBeDefined();

    // 若直接采用服务端 summary，总支出只有 150，不会包含本地待同步的 30
    expect(computeSummaryFromGroups(serverGroups).totalExpense).toBe(150);
  });

  it('pendingDeletes 中的账单被剔除后分组与该账单金额同步减少', () => {
    const merged = mergePendingBillsIntoGroups(
      serverGroups,
      [],
      new Set([1]),
      '2026-12',
      'DESC',
      null,
      formatBillDate
    );

    const summary = computeSummaryFromGroups(merged);
    expect(summary.totalExpense).toBe(50);
    expect(summary.totalIncome).toBe(20);
    expect(merged.flatMap(group => group.items).find(item => item.id === 1)).toBeUndefined();
  });

  it('selectedTypeId 过滤 pending 账单，不匹配时不合并也不计入统计', () => {
    const pending: SubItem = makeItem({
      id: 0,
      localId: 'local-pending-type',
      syncStatus: 'syncing',
      payType: '1',
      rawAmount: 30,
      amount: -30,
      date: '2026-12-05',
      typeId: 9,
    });

    const merged = mergePendingBillsIntoGroups(
      serverGroups,
      [pending],
      new Set(),
      '2026-12',
      'DESC',
      2,
      formatBillDate
    );

    expect(computeSummaryFromGroups(merged)).toEqual({ totalExpense: 150, totalIncome: 20 });
    expect(merged.flatMap(group => group.items).find(item => item.localId === 'local-pending-type')).toBeUndefined();
  });

  it('无待同步账单与删除时原样返回 serverData（含空 currentDate 短路分支）', () => {
    expect(
      mergePendingBillsIntoGroups(serverGroups, [], new Set(), '2026-12', 'DESC', null, formatBillDate)
    ).toBe(serverGroups);

    const pending = makeItem({ localId: 'local-x', syncStatus: 'failed', date: '2026-12-05' });
    expect(
      mergePendingBillsIntoGroups(serverGroups, [pending], new Set(), '', 'DESC', null, formatBillDate)
    ).toBe(serverGroups);
  });
});
