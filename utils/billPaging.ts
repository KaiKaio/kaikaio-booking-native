import type { BillDetail, DailyBill } from '../types/bill';

/** 展平 DailyBill[] 分组为单条账单（用于跨页同日期合并去重） */
export const flattenDailyBills = (groups: DailyBill[]): Array<{ date: string; bill: any }> => {
  const flattened: Array<{ date: string; bill: any }> = [];
  groups.forEach(group => {
    group.bills.forEach(bill => {
      flattened.push({ date: group.date, bill });
    });
  });
  return flattened;
};

/**
 * 按日期分组合并多页结果（issue #17：同一天可能跨页分布）。
 * - 日期顺序按各页出现顺序（服务端已按 orderBy 排序）；
 * - 同日期：bills 按 id 去重合并（新页 id 覆盖旧 id，保持旧顺序）；
 * - 空页/空列表原样跳过。
 */
export const mergeDailyBillPages = (pages: DailyBill[][]): DailyBill[] => {
  const orderedDates: string[] = [];
  const billsByDate = new Map<string, Map<number, BillDetail>>();

  pages.forEach(page => {
    if (!page || page.length === 0) return;
    page.forEach(group => {
      if (!group) return;
      let billMap = billsByDate.get(group.date);
      if (!billMap) {
        billMap = new Map<number, BillDetail>();
        billsByDate.set(group.date, billMap);
        orderedDates.push(group.date);
      }
      group.bills.forEach(bill => {
        billMap.set(bill.id, bill);
      });
    });
  });

  return orderedDates.map(date => ({
    date,
    bills: Array.from(billsByDate.get(date)!.values()),
  }));
};
