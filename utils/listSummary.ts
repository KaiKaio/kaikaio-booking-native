import type { DailyBillGroup, SubItem } from '@/components/BillGroupItem';

/** 基于列表展示数据汇总统计，包含本地待同步账单（issue #16） */
export const computeSummaryFromGroups = (groups: DailyBillGroup[]): { totalExpense: number; totalIncome: number } => {
  return groups.reduce(
    (acc, group) => {
      acc.totalExpense += group.total;
      acc.totalIncome += group.income;
      return acc;
    },
    { totalExpense: 0, totalIncome: 0 }
  );
};

/** 合并本地待同步账单到服务端分组（由 List.tsx 的 mergePendingBills 抽取，逻辑保持一致） */
export const mergePendingBillsIntoGroups = (
  serverData: DailyBillGroup[],
  pendingBills: SubItem[],
  pendingDeletes: Set<number>,
  currentDate: string,
  orderBy: 'ASC' | 'DESC',
  selectedTypeId: number | null,
  formatBillDate: (dateValue: string) => string
): DailyBillGroup[] => {
  if (!currentDate || (pendingBills.length === 0 && pendingDeletes.size === 0)) {
    return serverData;
  }

  // 先过滤掉有待同步 delete op 的服务端账单，空分组直接丢弃
  const merged: DailyBillGroup[] = serverData
    .map(group => {
      const filteredItems = pendingDeletes.size > 0
        ? group.items.filter(item => !pendingDeletes.has(item.id))
        : group.items;
      if (filteredItems.length === 0) return null;
      if (filteredItems.length === group.items.length) {
        return { ...group, items: [...group.items] };
      }
      const totals = filteredItems.reduce(
        (acc, item) => {
          const absAmount = Math.abs(item.rawAmount ?? item.amount);
          if (item.payType === '1') {
            acc.total += absAmount;
          } else {
            acc.income += absAmount;
          }
          return acc;
        },
        { total: 0, income: 0 }
      );
      return {
        ...group,
        total: totals.total,
        income: totals.income,
        items: filteredItems,
      };
    })
    .filter((group): group is DailyBillGroup => group !== null);
  const monthPrefix = `${currentDate}-`;

  pendingBills
    .filter(item => item.localId && (item.syncStatus === 'failed' || item.syncStatus === 'syncing'))
    .filter(item => (selectedTypeId ? item.typeId === selectedTypeId : true))
    .forEach(pending => {
      const dateStr = formatBillDate(String(pending.date));
      if (!dateStr.startsWith(monthPrefix)) return;

      const group = merged.find(g => g.date === dateStr);
      const isExpense = pending.payType === '1';
      const amountAbs = Math.abs(pending.rawAmount ?? pending.amount);

      if (group) {
        if (!group.items.find(i => i.localId === pending.localId)) {
          group.items.push(pending);
          group.total += isExpense ? amountAbs : 0;
          group.income += isExpense ? 0 : amountAbs;
        }
      } else {
        const newGroup: DailyBillGroup = {
          date: dateStr,
          total: isExpense ? amountAbs : 0,
          income: isExpense ? 0 : amountAbs,
          items: [pending]
        };
        merged.push(newGroup);
      }
    });

  // 重新排序 items 和 groups
  merged.forEach(group => {
    group.items.sort((a, b) => {
      const aTime = /^\d+$/.test(String(a.date)) ? parseInt(String(a.date), 10) : new Date(String(a.date)).getTime();
      const bTime = /^\d+$/.test(String(b.date)) ? parseInt(String(b.date), 10) : new Date(String(b.date)).getTime();
      return orderBy === 'ASC' ? aTime - bTime : bTime - aTime;
    });
  });

  merged.sort((a, b) => {
    const dateA = new Date(a.date).getTime();
    const dateB = new Date(b.date).getTime();
    return orderBy === 'ASC' ? dateA - dateB : dateB - dateA;
  });

  return merged;
};
