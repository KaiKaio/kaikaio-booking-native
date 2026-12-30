import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { addBill } from '../services/bill';
import { getApiBusinessErrorCode } from '../request';
import {
  PendingConfirmEntry,
  RecurringBill,
  advanceCycle,
  buildAddBillParams,
  collectDueDates,
  loadPendingConfirms,
  loadRecurringBills,
  parseDateStr,
  resolveRecurringBookId,
  savePendingConfirms,
  saveRecurringBillsMarkingChanged,
  todayStr,
} from '../services/recurringBills';
import { getActiveAccount } from '../utils/storage';
import { enqueuePendingBill } from '../utils/pendingBillQueue';
import { billRefreshBus } from '../utils/refreshBus';

// 待用户确认的周期账单条目（确认模式）
export interface PendingRecurringItem {
  bill: RecurringBill;
  dueDate: string;
}

/**
 * 推进某条周期账单的 nextDueDate（以 startDate 的"号"为锚点）
 */
function advanceBill(bill: RecurringBill, dueDate: string): RecurringBill {
  const anchorDay = parseDateStr(bill.startDate)?.getDate();
  return {
    ...bill,
    nextDueDate: advanceCycle(dueDate, bill.cycle, anchorDay),
  };
}

export type RecurringGenerateOutcome = 'created' | 'queued' | 'tombstoned';

/**
 * 生成一笔周期账单：优先调用 addBill；失败时写入离线待同步队列，
 * 由 List 页的重试逻辑后续补同步（复用现有 addBill 链路）。
 */
async function generateBill(
  bill: RecurringBill,
  dueDate: string,
  account: string
): Promise<RecurringGenerateOutcome> {
  const params = buildAddBillParams(bill, dueDate);
  const bookId = resolveRecurringBookId(bill);
  const localId = `recurring_${bill.id}_${bookId}_${dueDate}`;

  try {
    const res = await addBill({ ...params, client_local_id: localId });
    if (res.code === 200) {
      return 'created';
    }
    if (res.code === 409) {
      console.warn(
        `Periodic bill tombstoned (409): billId=${bill.id}, dueDate=${dueDate}, localId=${localId}`
      );
      return 'tombstoned';
    }
    throw new Error(res.msg || '周期账单生成失败');
  } catch (error) {
    if (getApiBusinessErrorCode(error) === 409) {
      console.warn(
        `Periodic bill tombstoned (409): billId=${bill.id}, dueDate=${dueDate}, localId=${localId}`
      );
      return 'tombstoned';
    }
    console.error('Failed to generate recurring bill, enqueue for retry', error);

    const item = {
      id: -Date.now(),
      type: bill.categoryName,
      icon: bill.categoryIcon || 'icon-qianming',
      remark: params.remark || '',
      amount: bill.type === '1' ? -bill.amount : bill.amount,
      typeId: bill.categoryId,
      date: String(params.date),
      payType: bill.type,
      rawAmount: bill.amount,
      syncStatus: 'failed' as const,
      localId,
      bookId,
      retryParams: { ...params, client_local_id: localId },
    };
    await enqueuePendingBill(account, item);
    return 'queued';
  }
}

/**
 * 周期账单运行器：App 启动 / 回到前台时检查到期的周期账单。
 * - 静默模式：自动生成并推进到期日；
 * - 确认模式：收集待确认条目，由 UI 引导用户确认或跳过。
 */
export function useRecurringBillRunner() {
  const [pendingConfirms, setPendingConfirms] = useState<PendingRecurringItem[]>([]);
  // 静默生成的提示文案（由 UI 以 Toast 展示）
  const [silentToast, setSilentToast] = useState<string | null>(null);
  const runningRef = useRef(false);

  const run = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;

    try {
      const account = await getActiveAccount();
      if (!account) return;

      const bills = await loadRecurringBills(account);
      if (bills.length === 0) return;

      const storedEntries = await loadPendingConfirms(account);
      const pendingEntries: PendingConfirmEntry[] = storedEntries.map(e => ({
        ...e,
      }));
      const pendingEntryKeys = new Set(
        pendingEntries.map(e => `${e.billId}|${e.dueDate}`)
      );

      // 启动恢复：把上次未处理的确认项恢复进 state
      const restoredItems: PendingRecurringItem[] = [];
      for (const entry of pendingEntries) {
        if (entry.status !== 'pending') continue;
        const bill = bills.find(b => b.id === entry.billId);
        if (!bill) continue;
        const key = `${entry.billId}|${entry.dueDate}`;
        if (restoredItems.some(it => `${it.bill.id}|${it.dueDate}` === key)) {
          continue;
        }
        restoredItems.push({ bill, dueDate: entry.dueDate });
      }

      const today = todayStr();
      const confirmItems: PendingRecurringItem[] = [];
      const nextBills = bills.map(b => ({ ...b }));
      let silentCount = 0;
      let silentChanged = false;
      let confirmsChanged = false;

      for (let i = 0; i < nextBills.length; i++) {
        const dueDates = collectDueDates(nextBills[i], today);
        if (dueDates.length === 0) continue;

        for (const dueDate of dueDates) {
          if (nextBills[i].mode === 'silent') {
            const outcome = await generateBill(nextBills[i], dueDate, account);
            if (outcome === 'tombstoned') {
              const billId = nextBills[i].id;
              const entryIndex = pendingEntries.findIndex(
                e => e.billId === billId && e.dueDate === dueDate
              );
              const entry: PendingConfirmEntry = {
                billId,
                dueDate,
                status: 'tombstoned',
                updatedAt: Date.now(),
              };
              if (entryIndex >= 0) {
                pendingEntries[entryIndex] = entry;
              } else {
                pendingEntries.push(entry);
              }
              pendingEntryKeys.add(`${billId}|${dueDate}`);
              confirmsChanged = true;
            } else {
              silentCount += 1;
            }
            nextBills[i] = advanceBill(nextBills[i], dueDate);
            silentChanged = true;
          } else {
            // 确认模式：不推进 nextDueDate，持久化 pending 条目
            const key = `${nextBills[i].id}|${dueDate}`;
            if (!pendingEntryKeys.has(key)) {
              pendingEntryKeys.add(key);
              pendingEntries.push({
                billId: nextBills[i].id,
                dueDate,
                status: 'pending',
                updatedAt: Date.now(),
              });
              confirmsChanged = true;
            }
            confirmItems.push({ bill: nextBills[i], dueDate });
          }
        }
      }

      if (confirmsChanged) {
        await savePendingConfirms(account, pendingEntries);
      }
      // 保存并标记变更（仅静默模式推进后的 bills）
      if (silentChanged) {
        await saveRecurringBillsMarkingChanged(account, nextBills);
      }

      if (silentCount > 0) {
        setSilentToast(`已自动生成 ${silentCount} 笔周期账单`);
        billRefreshBus.notify();
      }
      if (restoredItems.length > 0 || confirmItems.length > 0) {
        setPendingConfirms(prev => {
          const merged = new Map<string, PendingRecurringItem>();
          for (const item of prev) {
            merged.set(`${item.bill.id}|${item.dueDate}`, item);
          }
          for (const item of [...restoredItems, ...confirmItems]) {
            merged.set(`${item.bill.id}|${item.dueDate}`, item);
          }
          return Array.from(merged.values());
        });
      }
    } catch (error) {
      console.error('Recurring bill runner error', error);
    } finally {
      runningRef.current = false;
    }
  }, []);

  useEffect(() => {
    run();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') run();
    });
    return () => subscription.remove();
  }, [run]);

  // 确认模式：用户确认生成全部待确认账单（逐笔生成、逐笔落盘）
  const confirmAll = useCallback(async () => {
    const items = pendingConfirms;
    setPendingConfirms([]);
    if (items.length === 0) return;

    const account = await getActiveAccount();
    if (!account) return;

    const storedEntries = await loadPendingConfirms(account);
    const entries: PendingConfirmEntry[] = storedEntries.map(e => ({ ...e }));

    for (const item of items) {
      const outcome = await generateBill(item.bill, item.dueDate, account);
      const index = entries.findIndex(
        e => e.billId === item.bill.id && e.dueDate === item.dueDate
      );
      const entry: PendingConfirmEntry = {
        billId: item.bill.id,
        dueDate: item.dueDate,
        status: outcome === 'tombstoned' ? 'tombstoned' : 'confirmed',
        updatedAt: Date.now(),
      };
      if (index >= 0) {
        entries[index] = entry;
      } else {
        entries.push(entry);
      }
      await savePendingConfirms(account, entries);
    }

    // 推进对应配置的 nextDueDate（重新加载，避免覆盖并发修改）
    const bills = await loadRecurringBills(account);
    let billsChanged = false;
    for (const item of items) {
      const index = bills.findIndex(b => b.id === item.bill.id);
      if (index < 0) continue;
      bills[index] = advanceBill(bills[index], item.dueDate);
      billsChanged = true;
    }
    if (billsChanged) {
      await saveRecurringBillsMarkingChanged(account, bills);
    }

    // 清掉 pending 条目（confirmed/skipped 保留供审计）
    await savePendingConfirms(
      account,
      entries.filter(e => e.status !== 'pending')
    );

    billRefreshBus.notify();
  }, [pendingConfirms]);

  // 确认模式：本次跳过（持久化 skipped 决策并推进到期日）
  const skipAll = useCallback(async () => {
    const items = pendingConfirms;
    setPendingConfirms([]);
    if (items.length === 0) return;

    const account = await getActiveAccount();
    if (!account) return;

    const storedEntries = await loadPendingConfirms(account);
    const entries: PendingConfirmEntry[] = storedEntries.map(e => ({ ...e }));
    for (const item of items) {
      const index = entries.findIndex(
        e => e.billId === item.bill.id && e.dueDate === item.dueDate
      );
      const entry: PendingConfirmEntry = {
        billId: item.bill.id,
        dueDate: item.dueDate,
        status: 'skipped',
        updatedAt: Date.now(),
      };
      if (index >= 0) {
        entries[index] = entry;
      } else {
        entries.push(entry);
      }
    }
    await savePendingConfirms(
      account,
      entries.filter(e => e.status !== 'pending')
    );

    const bills = await loadRecurringBills(account);
    let billsChanged = false;
    for (const item of items) {
      const index = bills.findIndex(b => b.id === item.bill.id);
      if (index < 0) continue;
      bills[index] = advanceBill(bills[index], item.dueDate);
      billsChanged = true;
    }
    if (billsChanged) {
      await saveRecurringBillsMarkingChanged(account, bills);
    }
  }, [pendingConfirms]);

  const clearSilentToast = useCallback(() => setSilentToast(null), []);

  return { pendingConfirms, confirmAll, skipAll, silentToast, clearSilentToast };
}
