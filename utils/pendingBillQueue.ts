import { SubItem } from '../components/BillGroupItem';
import { getUserPendingBills, saveUserPendingBills } from './storage';

type SyncStatus = 'syncing' | 'synced' | 'failed';

// 模块级共享队列，所有操作进入同一个 Promise 链串行执行
let queueChain: Promise<unknown> = Promise.resolve();

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const result = queueChain.then(fn, fn);
  // 链尾接错误兜底，保证一次失败不阻断后续操作
  queueChain = result.catch(() => undefined);
  return result;
}

/**
 * 新增/更新指定账号的待同步账单（upsert）
 */
export function enqueuePendingBill(account: string, bill: SubItem): Promise<void> {
  return enqueue(async () => {
    if (!bill.localId) return;

    const bills = await getUserPendingBills(account);
    const nextPendingBills: SubItem[] = bills.filter(item => item.localId !== bill.localId);

    if (bill.syncStatus === 'failed' || bill.syncStatus === 'syncing') {
      nextPendingBills.unshift(bill);
    }

    await saveUserPendingBills(account, nextPendingBills);
  });
}

/**
 * 从指定账号的待同步队列移除某条记录
 */
export function removePendingBill(account: string, localId: string): Promise<void> {
  return enqueue(async () => {
    const bills = await getUserPendingBills(account);
    const nextPendingBills: SubItem[] = bills.filter(item => item.localId !== localId);
    await saveUserPendingBills(account, nextPendingBills);
  });
}

/**
 * 更新指定账号待同步队列中某条记录的状态；synced 时直接移除
 */
export function updatePendingBillStatus(
  account: string,
  localId: string,
  status: SyncStatus
): Promise<void> {
  return enqueue(async () => {
    const bills = await getUserPendingBills(account);
    const targetIndex = bills.findIndex(item => item.localId === localId);
    if (targetIndex < 0) return;

    if (status === 'synced') {
      bills.splice(targetIndex, 1);
    } else {
      bills[targetIndex] = {
        ...bills[targetIndex],
        syncStatus: status,
      };
    }

    await saveUserPendingBills(account, bills);
  });
}

/**
 * 读取指定账号的待同步账单（走队列，保证读到最新已落盘状态）
 */
export function getPendingBills(account: string): Promise<SubItem[]> {
  return enqueue(async () => {
    try {
      const bills = await getUserPendingBills(account);
      return Array.isArray(bills) ? bills : [];
    } catch (error) {
      console.error('Failed to load pending bills', error);
      return [];
    }
  });
}

/**
 * 清空指定账号的待同步队列
 */
export function clearPendingBills(account: string): Promise<void> {
  return enqueue(async () => {
    await saveUserPendingBills(account, []);
  });
}

/**
 * 复用模块级串行队列（供离线操作日志读写使用，避免跨模块并发写存储）
 */
export function enqueueQueued<T>(fn: () => Promise<T>): Promise<T> {
  return enqueue(fn);
}
