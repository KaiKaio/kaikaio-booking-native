import {
  generateLocalId,
  formatBillDate,
  parseBillDate,
  transformDailyBills,
  applyTypeAndOrder,
  recalculateGroup,
  buildSubItemFromServer,
  optimisticAddBill,
  buildFlatRows,
} from '../utils/billListUtils';
import type { DailyBillGroup, SubItem } from '../components/BillGroupItem';
import type { BillDetail } from '../types/bill';
import type { Category } from '../types/category';

const makeItem = (overrides: Partial<SubItem> = {}): SubItem => ({
  id: 1,
  type: '餐饮',
  icon: '🍚',
  remark: '',
  amount: -10,
  typeId: 1,
  date: '2026-12-01T10:00:00',
  payType: '1',
  rawAmount: 10,
  ...overrides,
});

const iconOf = (name: string) => `icon:${name}`;

describe('BillListUtils', () => {
  it('generateLocalId 生成 local_ 前缀且包含随机串的本地 id', () => {
    const id = generateLocalId();
    expect(id.startsWith('local_')).toBe(true);
    expect(id).toMatch(/^local_\d+(?:_[a-z0-9]+)?$/);
  });

  it('formatBillDate 支持时间戳字符串、日期字符串与非法值', () => {
    const ts = 1703400000000;
    const d = new Date(ts);
    const pad = (n: number) => String(n).padStart(2, '0');
    expect(formatBillDate(String(ts))).toBe(
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    );
    expect(formatBillDate('2026-12-24T12:00:00')).toBe('2026-12-24');
    expect(formatBillDate('not-a-date')).toBe('');
    expect(formatBillDate('')).toBe('');
  });

  it('parseBillDate 解析纯数字时间戳/日期字符串，非法值返回 null', () => {
    const ts = 1703400000000;
    expect(parseBillDate(String(ts))?.getTime()).toBe(ts);
    expect(parseBillDate('2026-12-24T12:00:00')?.getTime()).toBe(
      new Date('2026-12-24T12:00:00').getTime()
    );
    expect(parseBillDate('not-a-date')).toBeNull();
  });

  it('transformDailyBills 分别累计支出与收入并生成带符号金额', () => {
    const result = transformDailyBills(
      [
        {
          date: '2026-12-01',
          bills: [
            {
              id: 11,
              pay_type: '1',
              amount: '12.50',
              date: '2026-12-01',
              type_id: 1,
              type_name: '餐饮',
              remark: '午饭',
              create_time: '',
            },
            {
              id: 12,
              pay_type: '2',
              amount: '20.50',
              date: '2026-12-01',
              type_id: 2,
              type_name: '工资',
              remark: '',
              create_time: '',
            },
          ],
        },
      ],
      iconOf
    );

    expect(result).toHaveLength(1);
    expect(result[0].date).toBe('2026-12-01');
    expect(result[0].total).toBe(12.5);
    expect(result[0].income).toBe(20.5);
    expect(result[0].items[0]).toMatchObject({
      id: 11,
      type: '餐饮',
      icon: 'icon:餐饮',
      amount: -12.5,
      rawAmount: 12.5,
      payType: '1',
    });
    expect(result[0].items[1]).toMatchObject({
      id: 12,
      icon: 'icon:工资',
      amount: 20.5,
      rawAmount: 20.5,
      payType: '2',
    });
    expect(transformDailyBills([], iconOf)).toEqual([]);
  });

  it('applyTypeAndOrder 按日期排序、按类型过滤并剔除空分组', () => {
    const groups: DailyBillGroup[] = [
      {
        date: '2026-12-01',
        total: 10,
        income: 0,
        items: [
          makeItem({ id: 1, typeId: 1, date: '2026-12-01T10:00:00' }),
          makeItem({ id: 2, typeId: 2, date: '2026-12-01T12:00:00', payType: '2', amount: 20, rawAmount: 20 }),
        ],
      },
      {
        date: '2026-12-02',
        total: 0,
        income: 30,
        items: [
          makeItem({ id: 3, typeId: 2, date: '2026-12-02T08:00:00', payType: '2', amount: 30, rawAmount: 30 }),
        ],
      },
    ];

    const desc = applyTypeAndOrder(groups, 'DESC', null);
    expect(desc.map(g => g.date)).toEqual(['2026-12-02', '2026-12-01']);
    expect(desc[1].items.map(i => i.id)).toEqual([2, 1]);

    const asc = applyTypeAndOrder(groups, 'ASC', null);
    expect(asc.map(g => g.date)).toEqual(['2026-12-01', '2026-12-02']);
    expect(asc[0].items.map(i => i.id)).toEqual([1, 2]);

    const filtered = applyTypeAndOrder(groups, 'DESC', 1);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].date).toBe('2026-12-01');
    expect(filtered[0].items.map(i => i.id)).toEqual([1]);
    expect(filtered[0].total).toBe(10);
    expect(filtered[0].income).toBe(0);
  });

  it('applyTypeAndOrder 用原始 rawAmount 重算分组收支并过滤空组', () => {
    const groups: DailyBillGroup[] = [
      {
        date: '2026-12-03',
        total: 999,
        income: 999,
        items: [
          makeItem({ id: 4, typeId: 2, payType: '2', amount: 5, rawAmount: 5 }),
        ],
      },
    ];
    expect(applyTypeAndOrder(groups, 'DESC', 1)).toEqual([]);
  });

  it('recalculateGroup 根据明细重算支出/收入并优先使用 rawAmount', () => {
    const items: SubItem[] = [
      makeItem({ id: 1, payType: '1', amount: -25, rawAmount: 25 }),
      makeItem({ id: 2, payType: '2', amount: 40, rawAmount: 40 }),
      makeItem({ id: 3, payType: '1', amount: -7, rawAmount: undefined as unknown as number }),
    ];
    const group = recalculateGroup('2026-12-06', items);
    expect(group).toEqual({
      date: '2026-12-06',
      total: 32,
      income: 40,
      items,
    });
  });

  it('buildSubItemFromServer 保留 client_local_id 为 localId 并区分收支符号', () => {
    const base: BillDetail = {
      id: 21,
      pay_type: '1',
      amount: '18.8',
      date: '2026-12-07',
      type_id: 3,
      type_name: '交通',
      remark: '地铁',
      create_time: '',
      client_local_id: 'local_keep_me',
    };
    const expense = buildSubItemFromServer(base, iconOf);
    expect(expense).toMatchObject({
      id: 21,
      type: '交通',
      icon: 'icon:交通',
      amount: -18.8,
      rawAmount: 18.8,
      typeId: 3,
      date: '2026-12-07',
      payType: '1',
      localId: 'local_keep_me',
    });

    const income = buildSubItemFromServer(
      { ...base, id: 22, pay_type: '2', client_local_id: undefined },
      iconOf
    );
    expect(income.amount).toBe(18.8);
    expect(income.localId).toBeUndefined();
  });

  it('buildFlatRows 按分组顺序生成 header 与 item 行并使用预期 key', () => {
    const data: DailyBillGroup[] = [
      {
        date: '2026-12-02',
        total: 30,
        income: 10,
        items: [
          makeItem({ id: 1, localId: 'local_a', date: '2026-12-02' }),
          makeItem({ id: 2, date: '2026-12-02' }),
        ],
      },
      {
        date: '2026-12-01',
        total: 5,
        income: 0,
        items: [makeItem({ id: 3, date: '2026-12-01' })],
      },
    ];

    const rows = buildFlatRows(data);
    expect(rows.map(r => r.kind)).toEqual(['header', 'item', 'item', 'header', 'item']);
    expect(rows[0]).toEqual({
      kind: 'header',
      key: 'header:2026-12-02',
      date: '2026-12-02',
      total: 30,
      income: 10,
    });
    expect(rows[1]).toMatchObject({
      kind: 'item',
      key: 'item:local_a',
      isFirstItem: true,
      isLastItem: false,
      isGroupLastRow: false,
    });
    expect(rows[2]).toMatchObject({
      kind: 'item',
      key: 'item:2',
      isFirstItem: false,
      isLastItem: true,
      isGroupLastRow: true,
    });
    expect(rows[3]).toMatchObject({ kind: 'header', key: 'header:2026-12-01' });
    expect(rows[3]).not.toHaveProperty('isFirstItem');
    expect(rows[4]).toMatchObject({
      kind: 'item',
      key: 'item:3',
      isFirstItem: true,
      isLastItem: true,
      isGroupLastRow: true,
    });
  });

  it('buildFlatRows 单 item 组的 item 行三个位置字段全为 true', () => {
    const rows = buildFlatRows([
      {
        date: '2026-12-05',
        total: 10,
        income: 0,
        items: [makeItem({ id: 9, localId: 'local_single', date: '2026-12-05' })],
      },
    ]);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      kind: 'header',
      key: 'header:2026-12-05',
      date: '2026-12-05',
      total: 10,
      income: 0,
    });
    expect(rows[1]).toMatchObject({
      kind: 'item',
      key: 'item:local_single',
      isFirstItem: true,
      isLastItem: true,
      isGroupLastRow: true,
    });
  });

  it('optimisticAddBill 生成负 id、syncing 状态与 retryParams', () => {
    const categories: Category[] = [
      { id: 7, name: '餐饮', icon: '🍔', type: '1', user_id: 'u1' },
    ];
    const billData = {
      amount: 12.5,
      category: 7,
      categoryName: '餐饮',
      date: '2026-12-24',
      remark: '午饭',
      type: '1' as const,
    };
    const item = optimisticAddBill(billData, categories, iconOf);
    const timestamp = new Date('2026-12-24').getTime();

    expect(item.id).toBeLessThan(0);
    expect(item.syncStatus).toBe('syncing');
    expect(item.localId).toMatch(/^local_\d+(?:_[a-z0-9]+)?$/);
    expect(item).toMatchObject({
      type: '餐饮',
      icon: '🍔',
      remark: '午饭',
      amount: -12.5,
      typeId: 7,
      date: timestamp.toString(),
      payType: '1',
      rawAmount: 12.5,
    });
    expect(item.retryParams).toEqual({
      amount: '12.50',
      type_id: 7,
      type_name: '餐饮',
      date: timestamp,
      pay_type: '1',
      remark: '午饭',
      client_local_id: item.localId,
    });
  });

  it('optimisticAddBill 收入为正金额并在无分类时回退默认图标', () => {
    const item = optimisticAddBill(
      {
        amount: 88,
        category: 999,
        categoryName: '其他',
        date: '2026-12-24',
        remark: '',
        type: '2',
      },
      [],
      iconOf
    );
    expect(item.amount).toBe(88);
    expect(item.icon).toBe('icon-qianming');
    expect(item.typeId).toBe(999);
    expect(item.retryParams!.remark).toBe('');
  });
});
