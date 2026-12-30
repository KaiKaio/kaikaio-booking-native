import type { BillRow, DailyBillGroup, SubItem } from '../components/BillGroupItem';
import type { BillData } from '../types/bill';
import type { BillDetail, DailyBill } from '../types/bill';
import type { Category } from '../types/category';

// 生成唯一本地ID
export const generateLocalId = () => `local_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

export const formatBillDate = (dateValue: string): string => {
  const dateObj = /^\d+$/.test(dateValue) ? new Date(parseInt(dateValue, 10)) : new Date(dateValue);
  if (Number.isNaN(dateObj.getTime())) return '';

  const year = dateObj.getFullYear();
  const month = String(dateObj.getMonth() + 1).padStart(2, '0');
  const day = String(dateObj.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export const parseBillDate = (dateValue: string): Date | null => {
  const dateObj = /^\d+$/.test(dateValue) ? new Date(parseInt(dateValue, 10)) : new Date(dateValue);
  if (Number.isNaN(dateObj.getTime())) return null;
  return dateObj;
};

export const transformDailyBills = (
  list: DailyBill[],
  getCategoryIcon: (name: string) => string
): DailyBillGroup[] => {
  return list.map((daily: DailyBill) => {
    let dailyTotal = 0;
    let dailyIncome = 0;

    const items: SubItem[] = daily.bills.map((bill: BillDetail) => {
      const amount = bill.amount;
      const isExpense = bill.pay_type === 1;
      const displayAmount = isExpense ? -amount : amount;

      if (isExpense) {
        dailyTotal += amount;
      } else {
        dailyIncome += amount;
      }

      return {
        id: bill.id,
        type: bill.type_name,
        icon: getCategoryIcon(bill.type_name),
        remark: bill.remark,
        amount: displayAmount,
        typeId: bill.type_id,
        payType: String(bill.pay_type) as '1' | '2',
        date: bill.date,
        rawAmount: amount,
        ...(bill.book_id !== undefined ? { bookId: bill.book_id } : {}),
        ...(bill.version !== undefined ? { version: bill.version } : {}),
      };
    });

    return {
      date: daily.date,
      total: dailyTotal,
      income: dailyIncome,
      items,
    };
  });
};

export const applyTypeAndOrder = (
  groups: DailyBillGroup[],
  orderBy: 'ASC' | 'DESC',
  selectedTypeId: number | null
): DailyBillGroup[] => {
  const sortedGroups = [...groups]
    .map(group => ({ ...group, items: [...group.items] }))
    .sort((a, b) => {
      const dateA = new Date(a.date).getTime();
      const dateB = new Date(b.date).getTime();
      return orderBy === 'ASC' ? dateA - dateB : dateB - dateA;
    });

  return sortedGroups
    .map(group => {
      const filteredItems = selectedTypeId ? group.items.filter(item => item.typeId === selectedTypeId) : group.items;

      const sortedItems = filteredItems.sort((a, b) => {
        const aTime = /^\d+$/.test(String(a.date)) ? parseInt(String(a.date), 10) : new Date(String(a.date)).getTime();
        const bTime = /^\d+$/.test(String(b.date)) ? parseInt(String(b.date), 10) : new Date(String(b.date)).getTime();
        return orderBy === 'ASC' ? aTime - bTime : bTime - aTime;
      });

      const totals = sortedItems.reduce(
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
        items: sortedItems,
      };
    })
    .filter(group => group.items.length > 0);
};

export const recalculateGroup = (date: string, items: SubItem[]): DailyBillGroup => {
  const totals = items.reduce(
    (acc, item) => {
      const amountAbs = Math.abs(item.rawAmount ?? item.amount);
      if (item.payType === '1') {
        acc.total += amountAbs;
      } else {
        acc.income += amountAbs;
      }
      return acc;
    },
    { total: 0, income: 0 }
  );

  return {
    date,
    total: totals.total,
    income: totals.income,
    items,
  };
};

// 从服务器构建 SubItem
export const buildSubItemFromServer = (
  bill: BillDetail,
  getCategoryIcon: (name: string) => string
): SubItem => {
  const payType = String(bill.pay_type) as '1' | '2';
  const amountAbs = bill.amount;

  return {
    id: bill.id,
    type: bill.type_name,
    icon: getCategoryIcon(bill.type_name),
    remark: bill.remark,
    amount: payType === '1' ? -amountAbs : amountAbs,
    typeId: bill.type_id,
    date: String(bill.date),
    payType,
    rawAmount: amountAbs,
    localId: bill.client_local_id || undefined, // 关键：从服务端保留 localId，防止被替换后丢失高亮匹配
    ...(bill.book_id !== undefined ? { bookId: bill.book_id } : {}),
    ...(bill.version !== undefined ? { version: bill.version } : {}),
  };
};

export const optimisticAddBill = (
  billData: BillData,
  categories: Category[],
  _getCategoryIcon: (name: string) => string,
  bookId?: number
): SubItem => {
  const localId = generateLocalId();
  const isExpense = billData.type === '1';
  const category = categories.find(c => c.id === billData.category);

  return {
    id: -Date.now(), // 临时负ID
    type: billData.categoryName,
    icon: category?.icon || 'icon-qianming',
    remark: billData.remark,
    amount: isExpense ? -billData.amount : billData.amount,
    typeId: billData.category,
    date: new Date(billData.date).getTime().toString(),
    payType: billData.type,
    rawAmount: billData.amount,
    syncStatus: 'syncing',
    localId,
    ...(bookId !== undefined ? { bookId } : {}),
    retryParams: {
      amount: billData.amount,
      type_id: billData.category,
      type_name: billData.categoryName,
      date: new Date(billData.date).getTime(),
      pay_type: Number(billData.type), // API 契约 pay_type 为 number
      remark: billData.remark || '',
      client_local_id: localId,
      ...(bookId !== undefined ? { book_id: bookId } : {}),
    }
  };
};

// 扁平化列表数据：data 仍是唯一数据源，这里派生 header/item 行序列
export const buildFlatRows = (data: DailyBillGroup[]): BillRow[] => {
  const rows: BillRow[] = [];
  data.forEach(group => {
    rows.push({
      kind: 'header',
      key: `header:${group.date}`,
      date: group.date,
      total: group.total,
      income: group.income,
    });
    group.items.forEach((subItem, index) => {
      const isLast = index === group.items.length - 1;
      rows.push({
        kind: 'item',
        key: `item:${subItem.localId || subItem.id}`,
        item: subItem,
        isFirstItem: index === 0,
        isLastItem: isLast,
        isGroupLastRow: isLast,
      });
    });
  });
  return rows;
};
