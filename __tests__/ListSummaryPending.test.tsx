import { computeSummaryFromGroups, mergePendingBillsIntoGroups, mergePendingUpdatesIntoGroups } from '../utils/listSummary';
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

describe('mergePendingUpdatesIntoGroups', () => {
  const getCategoryIcon = (name: string) => 'icon-' + name;
  const realFormatBillDate = (dateValue: string): string => {
    const dateObj = /^\d+$/.test(dateValue) ? new Date(parseInt(dateValue, 10)) : new Date(dateValue);
    if (Number.isNaN(dateObj.getTime())) return '';
    const year = dateObj.getFullYear();
    const month = String(dateObj.getMonth() + 1).padStart(2, '0');
    const day = String(dateObj.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };
  const callMerge = (
    groups: DailyBillGroup[],
    updates: { billId: number; payload: Parameters<typeof mergePendingUpdatesIntoGroups>[1][number]['payload'] }[],
    selectedTypeId: number | null = null
  ) =>
    mergePendingUpdatesIntoGroups(
      groups,
      updates,
      '2026-12',
      selectedTypeId,
      realFormatBillDate,
      getCategoryIcon
    );

  it('1. 金额 overlay：覆盖 amount/rawAmount 并重算分组 total，收入不受影响', () => {
    const merged = callMerge(serverGroups, [{ billId: 1, payload: { amount: 80 } }]);
    const group = merged.find(g => g.date === '2026-12-01')!;
    const item = group.items.find(i => i.id === 1)!;
    expect(item.amount).toBe(-80);
    expect(item.rawAmount).toBe(80);
    expect(item.payType).toBe('1');
    expect(group.total).toBe(80);
    expect(group.income).toBe(20);
  });

  it('2. pay_type 翻转：收入 20 改为支出后 amount=-20、payType=1、分组 total=20、income=0', () => {
    const input: DailyBillGroup[] = [
      {
        date: '2026-12-01',
        total: 0,
        income: 20,
        items: [makeItem({ id: 2, date: '2026-12-01', payType: '2', amount: 20, rawAmount: 20, type: '工资' })],
      },
    ];
    const merged = callMerge(input, [{ billId: 2, payload: { amount: 20, pay_type: 1 } }]);
    const group = merged.find(g => g.date === '2026-12-01')!;
    const item = group.items.find(i => i.id === 2)!;
    expect(item.amount).toBe(-20);
    expect(item.payType).toBe('1');
    expect(item.rawAmount).toBe(20);
    expect(group.total).toBe(20);
    expect(group.income).toBe(0);
  });

  it('3. 类型变更：typeId、type 与 icon 同步更新', () => {
    const merged = callMerge(serverGroups, [
      { billId: 1, payload: { type_id: 9, type_name: '房租', amount: 100, pay_type: 1 } },
    ]);
    const item = merged.flatMap(g => g.items).find(i => i.id === 1)!;
    expect(item.typeId).toBe(9);
    expect(item.type).toBe('房租');
    expect(item.icon).toBe('icon-房租');
  });

  it('4. 日期月内移动：item 进入新日期分组（原空分组消失）', () => {
    const ts = new Date(2026, 11, 3, 0, 0, 0).getTime();
    const merged = callMerge(serverGroups, [{ billId: 3, payload: { date: ts } }]);

    const targetGroup = merged.find(g => g.date === '2026-12-03');
    expect(targetGroup).toBeDefined();
    expect(targetGroup!.items.map(i => i.id)).toEqual([3]);
    expect(targetGroup!.items[0].date).toBe(String(ts));
    expect(targetGroup!.total).toBe(50);
    expect(merged.find(g => g.date === '2026-12-02')).toBeUndefined();
    // fixture 分组顺序为 ASC（12-01 在前），新分组 12-03 按 ASC 插入尾部
    expect(merged.map(g => g.date)).toEqual(['2026-12-01', '2026-12-03']);
  });

  it('5. 日期移出当月：item 从当月列表消失', () => {
    const ts = new Date(2027, 0, 5, 0, 0, 0).getTime();
    const merged = callMerge(serverGroups, [{ billId: 1, payload: { date: ts } }]);

    expect(merged.flatMap(g => g.items).find(i => i.id === 1)).toBeUndefined();
    expect(merged.flatMap(g => g.items).map(i => i.id).sort()).toEqual([2, 3]);
    expect(merged.every(g => g.date.startsWith('2026-12-'))).toBe(true);
  });

  it('6. 找不到 billId：原样返回等价数据，不抛错也不新增 item', () => {
    const merged = callMerge(serverGroups, [{ billId: 999, payload: { amount: 500 } }]);
    expect(merged).toEqual(serverGroups);
    expect(merged.flatMap(g => g.items)).toHaveLength(3);
  });

  it('7. 入参不被修改：groups 及其 items 字段和引用保持不变', () => {
    const snapshot = JSON.parse(JSON.stringify(serverGroups));
    const itemRefs = serverGroups.map(g => g.items.map(i => i));
    const groupRefs = serverGroups.slice();

    callMerge(serverGroups, [
      { billId: 1, payload: { amount: 1, pay_type: 2, type_id: 9, type_name: '新类', remark: '改', date: new Date(2026, 11, 5).getTime() } },
      { billId: 3, payload: { date: new Date(2027, 0, 2).getTime() } },
    ]);

    expect(serverGroups).toEqual(snapshot);
    expect(serverGroups).toHaveLength(groupRefs.length);
    serverGroups.forEach((group, idx) => {
      expect(group).toBe(groupRefs[idx]);
      group.items.forEach((item, j) => {
        expect(item).toBe(itemRefs[idx][j]);
      });
    });
  });

  it('8. selectedTypeId 过滤：update 改成不匹配的 type_id 后该 item 被剔除', () => {
    const input: DailyBillGroup[] = [
      {
        date: '2026-12-01',
        total: 30,
        income: 0,
        items: [
          makeItem({ id: 1, typeId: 2, amount: -10, rawAmount: 10 }),
          makeItem({ id: 2, typeId: 2, amount: -20, rawAmount: 20 }),
        ],
      },
    ];
    const merged = callMerge(input, [{ billId: 1, payload: { type_id: 9, type_name: '其它' } }], 2);

    expect(merged).toHaveLength(1);
    expect(merged[0].items.map(i => i.id)).toEqual([2]);
    expect(merged[0].total).toBe(20);
  });

  it('9. pendingUpdates 为空数组时返回与输入等价', () => {
    expect(callMerge(serverGroups, [])).toEqual(serverGroups);
    expect(callMerge(serverGroups, [])).toBe(serverGroups);
  });
});
