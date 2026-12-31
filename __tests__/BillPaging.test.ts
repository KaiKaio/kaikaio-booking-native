import {
  collectPageBillIds,
  flattenDailyBills,
  isSamePageContent,
  mergeDailyBillPages,
  sumBillAmounts,
} from '../utils/billPaging';
import type { BillDetail, DailyBill } from '../types/bill';

const makeBill = (id: number, overrides: Partial<BillDetail> = {}): BillDetail => ({
  id,
  pay_type: 1,
  amount: 10,
  date: '2026-12-01',
  type_id: 1,
  type_name: '餐饮',
  remark: `bill-${id}`,
  create_time: '2026-12-01 12:00:00',
  ...overrides,
});

describe('billPaging', () => {
  describe('flattenDailyBills', () => {
    it('展平分组后条数正确且保留 date', () => {
      const groups: DailyBill[] = [
        { date: '2026-12-01', bills: [makeBill(1), makeBill(2)] },
        { date: '2026-12-02', bills: [makeBill(3)] },
      ];

      const flattened = flattenDailyBills(groups);

      expect(flattened).toHaveLength(3);
      expect(flattened.map(item => item.date)).toEqual([
        '2026-12-01',
        '2026-12-01',
        '2026-12-02',
      ]);
      expect(flattened.map(item => item.bill.id)).toEqual([1, 2, 3]);
    });

    it('空数组返回 []', () => {
      expect(flattenDailyBills([])).toEqual([]);
    });
  });

  describe('mergeDailyBillPages', () => {
    it('空页跳过：[[], [g1], []] 结果等于 g1 的分组', () => {
      const g1: DailyBill = {
        date: '2026-12-01',
        bills: [makeBill(1), makeBill(2)],
      };

      expect(mergeDailyBillPages([[], [g1], []])).toEqual([g1]);
    });

    it('跨页同日期合并 bills', () => {
      const b1 = makeBill(1);
      const b2 = makeBill(2);
      const pages: DailyBill[][] = [
        [{ date: '2026-12-01', bills: [b1] }],
        [{ date: '2026-12-01', bills: [b2] }],
      ];

      const merged = mergeDailyBillPages(pages);

      expect(merged).toHaveLength(1);
      expect(merged[0].date).toBe('2026-12-01');
      expect(merged[0].bills.map(bill => bill.id)).toEqual([1, 2]);
      expect(merged[0].bills).toEqual([b1, b2]);
    });

    it('同 id 去重并用后出现的页覆盖、保持旧顺序', () => {
      const pages: DailyBill[][] = [
        [
          {
            date: '2026-12-01',
            bills: [
              makeBill(5, { amount: 10 }),
              makeBill(6, { amount: 20 }),
            ],
          },
        ],
        [
          {
            date: '2026-12-01',
            bills: [
              makeBill(5, { amount: 99, remark: 'updated' }),
              makeBill(7, { amount: 30 }),
            ],
          },
        ],
      ];

      const merged = mergeDailyBillPages(pages);

      expect(merged).toHaveLength(1);
      expect(merged[0].bills.map(bill => bill.id)).toEqual([5, 6, 7]);
      expect(merged[0].bills.find(bill => bill.id === 5)).toMatchObject({
        id: 5,
        amount: 99,
        remark: 'updated',
      });
      expect(merged[0].bills.filter(bill => bill.id === 5)).toHaveLength(1);
    });

    it('日期顺序保持各页出现顺序', () => {
      const pages: DailyBill[][] = [
        [
          { date: '2026-12-03', bills: [makeBill(1)] },
          { date: '2026-12-02', bills: [makeBill(2)] },
        ],
        [
          { date: '2026-12-02', bills: [makeBill(3)] },
          { date: '2026-12-01', bills: [makeBill(4)] },
        ],
      ];

      const merged = mergeDailyBillPages(pages);

      expect(merged.map(group => group.date)).toEqual([
        '2026-12-03',
        '2026-12-02',
        '2026-12-01',
      ]);
      expect(merged[1].bills.map(bill => bill.id)).toEqual([2, 3]);
    });

    it('全部空页返回 []', () => {
      expect(mergeDailyBillPages([[], [], []])).toEqual([]);
    });

    it('pages 为空数组返回 []', () => {
      expect(mergeDailyBillPages([])).toEqual([]);
    });
  });

  describe('collectPageBillIds', () => {
    it('多分组合并出 id 集合', () => {
      const groups: DailyBill[] = [
        { date: '2026-12-01', bills: [makeBill(1), makeBill(2)] },
        { date: '2026-12-02', bills: [makeBill(3)] },
      ];

      expect(collectPageBillIds(groups)).toEqual(new Set([1, 2, 3]));
    });

    it('空数组/undefined 返回空集合', () => {
      expect(collectPageBillIds([])).toEqual(new Set());
      expect(collectPageBillIds(undefined)).toEqual(new Set());
    });
  });

  describe('isSamePageContent', () => {
    it('id 集合相同（顺序不同）返回 true', () => {
      const a: DailyBill[] = [
        { date: '2026-12-01', bills: [makeBill(1), makeBill(2)] },
        { date: '2026-12-02', bills: [makeBill(3)] },
      ];
      const b: DailyBill[] = [
        { date: '2026-12-02', bills: [makeBill(3), makeBill(1)] },
        { date: '2026-12-01', bills: [makeBill(2)] },
      ];

      expect(isSamePageContent(a, b)).toBe(true);
    });

    it('id 集合不同返回 false', () => {
      const a: DailyBill[] = [{ date: '2026-12-01', bills: [makeBill(1), makeBill(2)] }];
      const b: DailyBill[] = [{ date: '2026-12-01', bills: [makeBill(1), makeBill(3)] }];

      expect(isSamePageContent(a, b)).toBe(false);
      expect(isSamePageContent(a, [{ date: '2026-12-01', bills: [makeBill(1)] }])).toBe(false);
    });
  });

  describe('sumBillAmounts', () => {
    it('按 pay_type 分支出/收入求和，非 1/2 不计', () => {
      const groups: DailyBill[] = [
        {
          date: '2026-12-01',
          bills: [
            makeBill(1, { pay_type: 1, amount: 10.5 }),
            makeBill(2, { pay_type: 2, amount: 20 }),
            makeBill(3, { pay_type: 3, amount: 999 }),
          ],
        },
        {
          date: '2026-12-02',
          bills: [makeBill(4, { pay_type: 1, amount: 4.5 })],
        },
      ];

      expect(sumBillAmounts(groups)).toEqual({ expense: 15, income: 20 });
    });

    it('空列表返回 { expense: 0, income: 0 }', () => {
      expect(sumBillAmounts([])).toEqual({ expense: 0, income: 0 });
      expect(sumBillAmounts(undefined)).toEqual({ expense: 0, income: 0 });
    });
  });
});
