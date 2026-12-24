import { flattenDailyBills, mergeDailyBillPages } from '../utils/billPaging';
import type { BillDetail, DailyBill } from '../types/bill';

const makeBill = (id: number, overrides: Partial<BillDetail> = {}): BillDetail => ({
  id,
  pay_type: '1',
  amount: '10.00',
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
              makeBill(5, { amount: '10.00' }),
              makeBill(6, { amount: '20.00' }),
            ],
          },
        ],
        [
          {
            date: '2026-12-01',
            bills: [
              makeBill(5, { amount: '99.00', remark: 'updated' }),
              makeBill(7, { amount: '30.00' }),
            ],
          },
        ],
      ];

      const merged = mergeDailyBillPages(pages);

      expect(merged).toHaveLength(1);
      expect(merged[0].bills.map(bill => bill.id)).toEqual([5, 6, 7]);
      expect(merged[0].bills.find(bill => bill.id === 5)).toMatchObject({
        id: 5,
        amount: '99.00',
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
});
