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

/** 收集一页列表的账单 id 集合（issue #64 快照校验） */
export const collectPageBillIds = (list: DailyBill[] | undefined | null): Set<number> => {
  const ids = new Set<number>();
  (list ?? []).forEach(group => {
    (group?.bills ?? []).forEach(bill => ids.add(bill.id));
  });
  return ids;
};

/** 两个页 1 列表的账单 id 集合是否相同（顺序无关，issue #64） */
export const isSamePageContent = (
  a: DailyBill[] | undefined | null,
  b: DailyBill[] | undefined | null
): boolean => {
  const sa = collectPageBillIds(a);
  const sb = collectPageBillIds(b);
  if (sa.size !== sb.size) return false;
  for (const id of sa) if (!sb.has(id)) return false;
  return true;
};

/** 页 1/列表的支出/收入金额合计（issue #64：与第 1 页 summary 对账） */
export const sumBillAmounts = (
  list: DailyBill[] | undefined | null
): { expense: number; income: number } => {
  const totals = { expense: 0, income: 0 };
  (list ?? []).forEach(group => {
    (group?.bills ?? []).forEach(bill => {
      if (bill.pay_type === 1) totals.expense += bill.amount;
      else if (bill.pay_type === 2) totals.income += bill.amount;
    });
  });
  return totals;
};
