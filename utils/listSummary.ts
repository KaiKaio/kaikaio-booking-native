import type { DailyBillGroup, SubItem } from '@/components/BillGroupItem';
import type { OfflineOpLogPayload } from './offlineOpLog';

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

const recalculateGroupTotals = (group: DailyBillGroup): void => {
  const totals = group.items.reduce(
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
  group.total = totals.total;
  group.income = totals.income;
};

/** 展示期 overlay 本地 pending update（issue #62），不修改入参、不写月缓存 */
export const mergePendingUpdatesIntoGroups = (
  groups: DailyBillGroup[],
  pendingUpdates: { billId: number; payload: OfflineOpLogPayload }[],
  currentDate: string,
  selectedTypeId: number | null,
  formatBillDate: (dateValue: string) => string,
  getCategoryIcon: (name: string) => string
): DailyBillGroup[] => {
  if (!currentDate || pendingUpdates.length === 0) {
    return groups;
  }

  let merged: DailyBillGroup[] = groups.map(group => ({
    ...group,
    items: group.items.map(item => ({ ...item })),
  }));
  const monthPrefix = `${currentDate}-`;

  // 根据既有分组顺序判断 date 排序方向（默认与列表一致 DESC）
  let ascending = false;
  for (let i = 0; i < groups.length - 1; i++) {
    const prevTime = new Date(groups[i].date).getTime();
    const nextTime = new Date(groups[i + 1].date).getTime();
    if (!Number.isNaN(prevTime) && !Number.isNaN(nextTime) && prevTime !== nextTime) {
      ascending = prevTime < nextTime;
      break;
    }
  }

  pendingUpdates.forEach(({ billId, payload }) => {
    if (!payload) return;
    const groupIndex = merged.findIndex(group => group.items.some(item => item.id === billId));
    if (groupIndex < 0) return;

    const sourceGroup = merged[groupIndex];
    const itemIndex = sourceGroup.items.findIndex(item => item.id === billId);
    if (itemIndex < 0) return;
    const item = { ...sourceGroup.items[itemIndex] };

    if (payload.amount !== undefined || payload.pay_type !== undefined) {
      const amountAbs = payload.amount !== undefined
        ? Math.abs(Number(payload.amount))
        : item.rawAmount;
      let payType = item.payType;
      if (payload.pay_type !== undefined) {
        const rawPayType = String(payload.pay_type);
        if (rawPayType === '1' || rawPayType === '2') {
          payType = rawPayType;
        }
      }
      item.rawAmount = amountAbs;
      item.payType = payType;
      item.amount = payType === '1' ? -amountAbs : amountAbs;
    }
    if (payload.type_id !== undefined) {
      item.typeId = payload.type_id;
    }
    if (payload.type_name !== undefined) {
      item.type = payload.type_name;
      item.icon = getCategoryIcon(item.type);
    }
    if (payload.remark !== undefined) {
      item.remark = payload.remark;
    }

    let targetDateStr = sourceGroup.date;
    if (payload.date !== undefined) {
      const formatted = formatBillDate(String(payload.date));
      if (formatted) {
        item.date = String(payload.date);
        targetDateStr = formatted;
      }
    }

    // 先从原分组移除（记录原位置以便留在原组时保持组内相对顺序）
    const nextSourceItems = sourceGroup.items.slice();
    nextSourceItems.splice(itemIndex, 1);
    merged[groupIndex] = { ...sourceGroup, items: nextSourceItems };

    if (!targetDateStr.startsWith(monthPrefix)) {
      // 已移出当月，不插回任何分组
    } else if (targetDateStr === sourceGroup.date) {
      const restoredItems = nextSourceItems.slice();
      restoredItems.splice(itemIndex, 0, item);
      merged[groupIndex] = { ...merged[groupIndex], items: restoredItems };
    } else {
      const targetGroup = merged.find(g => g.date === targetDateStr);
      if (targetGroup) {
        targetGroup.items.push(item);
      } else {
        const newGroup: DailyBillGroup = { date: targetDateStr, total: 0, income: 0, items: [item] };
        const targetTime = new Date(newGroup.date).getTime();
        let insertIndex = merged.length;
        for (let i = 0; i < merged.length; i++) {
          const groupTime = new Date(merged[i].date).getTime();
          if (Number.isNaN(groupTime) || Number.isNaN(targetTime)) continue;
          if (ascending ? targetTime < groupTime : targetTime > groupTime) {
            insertIndex = i;
            break;
          }
        }
        merged.splice(insertIndex, 0, newGroup);
      }
    }

    merged = merged.filter(group => group.items.length > 0);
    merged.forEach(recalculateGroupTotals);
  });

  if (selectedTypeId) {
    merged = merged
      .map(group => ({ ...group, items: group.items.filter(item => item.typeId === selectedTypeId) }))
      .filter(group => group.items.length > 0);
    merged.forEach(recalculateGroupTotals);
  }

  return merged;
};
