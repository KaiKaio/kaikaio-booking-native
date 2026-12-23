import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, AppStateStatus } from 'react-native';
// 注意：你需要安装 expo-clipboard: npx expo install expo-clipboard
import * as Clipboard from 'expo-clipboard';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { billParser } from '../services/parser';
import { ParsedBill } from '../services/parser/types';
import {
  addPaymentNotificationListener,
  ackPaymentNotificationById,
  getPendingPaymentNotifications,
  isPaymentNotificationAvailable,
  isNotificationListenerGranted,
  PaymentNotificationEvent
} from '../services/paymentNotification';
import { getActiveAccount, getAutoBillNotificationEnabled } from '../utils/storage';
import { todayStr } from '../services/recurringBills';
import { traceSync } from '../utils/perfTracing';

// 用户隔离的「已识别账单」哈希 key 前缀（去重：已导入过的账单不再重复弹窗）
const SEEN_HASHES_PREFIX = 'clipboard_seen_hashes';
// 最多保留的哈希条数，防止无限增长
const MAX_SEEN_HASHES = 200;
// 防抖窗口：同一内容短时间内不重复触发
const DEBOUNCE_MS = 60 * 1000;
// 通知使用权失效提示每天只提醒一次，记录已提示日期（与漏记轻提示同一模式）
const NOTIF_PERM_HINT_DATE_PREFIX = 'notif_perm_hint_date';

// —— 支付通知去重 ——
// 关键：去重必须只针对「同一条通知的重复送达」，不能针对「内容相同的不同笔支付」。
// 微信/支付宝的扣费通知经常只有金额（如「已扣费¥9.29」），不含商户与时间，
// 若按文案做长期去重，同额的第二笔及之后的支付会被永久静默丢弃。
// 因此：
//   1) 事件级 ID = 来源 + 标题 + 正文 + 通知 postTime：实时 emit 与缓冲兜底重复送达同一
//      条时 ID 完全一致，可靠去重；并按账号持久化，进程重启后重复拉取同一事件仍能命中；
//   2) 文案级短窗口（10s）：仅兜底系统分组通知造成的瞬时重复，不阻挡同额的不同笔支付。
const NOTIF_CONTENT_DEDUP_WINDOW_MS = 10 * 1000;
const NOTIF_SEEN_ID_LIMIT = 500;
// 已处理事件 ID 的持久化 key 前缀（与 inbox 一致，按账号隔离）
const NOTIF_SEEN_IDS_PREFIX = 'notif_seen_ids';

export const getNotifSeenIdsKey = (account: string) => `${NOTIF_SEEN_IDS_PREFIX}:${account}`;

/** 内存热缓存：当前账号已处理的通知事件 ID（启动时从 AsyncStorage 加载，写入时双写） */
const notifSeenIds = new Set<string>();
/** 内存中文案 → 最近处理时间（10s 窗口内视为同一条） */
const notifContentSeenAt = new Map<string, number>();

// 热缓存当前对应账号 / 已加载账号 / 加载中 Promise，避免同一账号重复读盘
let notifSeenAccount: string | null = null;
let notifSeenLoadedAccount: string | null = null;
let notifSeenLoadPromise: Promise<void> | null = null;
// 写入/清理串行化，避免多笔通知同时落盘造成旧快照覆盖新快照
let notifSeenPersistChain: Promise<unknown> = Promise.resolve();
// reset 代际号：避免 reset 之前发起的异步加载把旧数据回填进内存
let notifSeenGeneration = 0;

function enqueueNotifSeenPersist(task: () => Promise<void>): void {
  const run = notifSeenPersistChain.then(task, task);
  notifSeenPersistChain = run.then(
    () => undefined,
    () => undefined
  );
}

function trimNotifSeenIds() {
  if (notifSeenIds.size <= NOTIF_SEEN_ID_LIMIT) return;
  for (const id of notifSeenIds) {
    notifSeenIds.delete(id);
    if (notifSeenIds.size <= NOTIF_SEEN_ID_LIMIT / 2) break;
  }
}

function trimNotifContentSeen(now: number) {
  if (notifContentSeenAt.size <= NOTIF_SEEN_ID_LIMIT) return;
  for (const [key, time] of notifContentSeenAt) {
    if (now - time > NOTIF_CONTENT_DEDUP_WINDOW_MS) notifContentSeenAt.delete(key);
  }
}

/** 把当前账号内存中的已处理事件 ID 落盘（内存热缓存为准，整份快照覆盖写） */
function persistNotifSeenIds(account: string): void {
  if (!account) return;
  const snapshot = [...notifSeenIds];
  const key = getNotifSeenIdsKey(account);
  enqueueNotifSeenPersist(async () => {
    try {
      await AsyncStorage.setItem(key, JSON.stringify(snapshot));
    } catch (error) {
      console.error('Failed to persist notification seen ids', error);
    }
  });
}

/**
 * 从 AsyncStorage 加载指定账号的已处理事件 ID 到内存热缓存。
 * 同一账号只加载一次；切换账号时清空旧账号的内存缓存与短窗口状态。
 */
export async function loadNotificationDedupState(account: string): Promise<void> {
  if (!account) return;
  if (notifSeenLoadedAccount === account) return;
  if (notifSeenLoadPromise) {
    try {
      await notifSeenLoadPromise;
    } catch (error) {
      console.error('Failed to await notification seen ids load', error);
    }
    if (notifSeenLoadedAccount === account) return;
  }

  if (notifSeenAccount !== account) {
    // 切换账号：内存状态不能跨账号复用
    notifSeenIds.clear();
    notifContentSeenAt.clear();
    notifSeenAccount = account;
    notifSeenLoadedAccount = null;
  }

  const generation = notifSeenGeneration;
  const load = (async () => {
    let stored: string[] = [];
    let readOk = true;
    try {
      const raw = await AsyncStorage.getItem(getNotifSeenIdsKey(account));
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          stored = parsed.filter((id): id is string => typeof id === 'string');
        }
      }
    } catch (error) {
      // 读取失败时不阻塞通知处理，保留当前内存状态，后续通知再重试加载
      readOk = false;
      console.error('Failed to load notification seen ids', error);
    }
    if (generation !== notifSeenGeneration) return;
    if (!readOk) return;
    for (const id of stored) notifSeenIds.add(id);
    trimNotifSeenIds();
    notifSeenLoadedAccount = account;
  })();

  notifSeenLoadPromise = load;
  try {
    await load;
  } finally {
    if (notifSeenLoadPromise === load) notifSeenLoadPromise = null;
  }
}

/**
 * 判断该通知是否已处理过；未处理过则记录为已处理。
 * @param eventId 事件级唯一 ID
 * @param content 拼好来源前缀的完整文案
 * @param account 当前账号；传入时把事件 ID 同步落盘，进程重启后仍可去重
 */
export function markNotificationHandled(
  eventId: string,
  content: string,
  account?: string
): boolean {
  const now = Date.now();
  if (notifSeenIds.has(eventId)) return true;
  const contentKey = hashText(content);
  const last = notifContentSeenAt.get(contentKey);
  if (last !== undefined && now - last < NOTIF_CONTENT_DEDUP_WINDOW_MS) return true;

  notifSeenIds.add(eventId);
  notifContentSeenAt.set(contentKey, now);
  trimNotifSeenIds();
  trimNotifContentSeen(now);
  // 未显式传 account 时回退到当前热缓存账号（供已加载状态的调用方使用）
  const persistAccount = account ?? notifSeenLoadedAccount;
  if (persistAccount) persistNotifSeenIds(persistAccount);
  return false;
}

/** 【测试用】重置通知去重状态（同步清内存，并清理已持久化的事件 ID） */
export function resetNotificationDedupState(): void {
  notifSeenGeneration += 1;
  notifSeenIds.clear();
  notifContentSeenAt.clear();
  notifSeenAccount = null;
  notifSeenLoadedAccount = null;
  notifSeenLoadPromise = null;
  enqueueNotifSeenPersist(async () => {
    try {
      const keys = await AsyncStorage.getAllKeys();
      for (const key of keys) {
        if (key.startsWith(`${NOTIF_SEEN_IDS_PREFIX}:`)) {
          await AsyncStorage.removeItem(key);
        }
      }
    } catch (error) {
      console.error('Failed to clear persisted notification seen ids', error);
    }
  });
}

export const getSeenHashesKey = (account: string) => `${SEEN_HASHES_PREFIX}:${account}`;

// —— 持久化自动记账 inbox ——
// 事件收到后不立即 ack：先写入 inbox，等用户确认/明确忽略后再 ack 原生缓冲，
// 避免「已 drain、用户还没点记一笔」期间进程被杀 / 解析失败导致丢单。
const AUTO_BILL_INBOX_PREFIX = 'auto_bill_inbox';

export const getAutoBillInboxKey = (account: string) => `${AUTO_BILL_INBOX_PREFIX}:${account}`;

export type PendingAutoBillStatus = 'pending' | 'awaiting_confirm' | 'saved' | 'ignored';

export interface PendingAutoBill {
  eventId: string;
  source: PaymentNotificationEvent['source'];
  title: string;
  text: string;
  time: number;
  parsedBill: ParsedBill | null;
  status: PendingAutoBillStatus;
}

function getPaymentEventId(event: PaymentNotificationEvent): string {
  if (event.id) return event.id;
  return hashText(`${event.source}|${event.title ?? ''}|${event.text ?? ''}|${event.time}`);
}

// inbox 读改写串行化，避免实时事件 / 兜底 drain / 确认忽略并发覆盖
let inboxWriteChain: Promise<unknown> = Promise.resolve();
function withInboxLock<T>(task: () => Promise<T>): Promise<T> {
  const run = inboxWriteChain.then(task, task);
  inboxWriteChain = run.then(() => undefined, () => undefined);
  return run;
}

function reviveParsedBill(raw: any): ParsedBill | null {
  if (!raw || typeof raw !== 'object') return null;
  const date = raw.date ? new Date(raw.date) : undefined;
  return {
    ...raw,
    date: date && !Number.isNaN(date.getTime()) ? date : undefined,
  };
}

async function loadAutoBillInbox(account: string): Promise<PendingAutoBill[]> {
  try {
    const raw = await AsyncStorage.getItem(getAutoBillInboxKey(account));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item: any) => ({
      ...item,
      parsedBill: reviveParsedBill(item?.parsedBill),
    }));
  } catch (error) {
    console.error('Failed to load auto bill inbox', error);
    return [];
  }
}

async function saveAutoBillInbox(account: string, items: PendingAutoBill[]): Promise<void> {
  await AsyncStorage.setItem(getAutoBillInboxKey(account), JSON.stringify(items));
}

async function updateAutoBillInboxStatus(
  eventId: string,
  status: PendingAutoBillStatus
): Promise<void> {
  if (!eventId) return;
  try {
    const account = await getActiveAccount();
    if (!account) return;
    await withInboxLock(async () => {
      const inbox = await loadAutoBillInbox(account);
      const index = inbox.findIndex(item => item.eventId === eventId);
      if (index < 0) return;
      inbox[index] = { ...inbox[index], status };
      await saveAutoBillInbox(account, inbox);
    });
  } catch (error) {
    console.error('Failed to update auto bill inbox status', error);
  }
}

/** 用户点「记一笔」且账单保存成功后：inbox 标记 saved，并 ack 原生缓冲 */
export async function confirmAutoBill(eventId: string): Promise<void> {
  await updateAutoBillInboxStatus(eventId, 'saved');
  ackPaymentNotificationById(eventId);
}

/** 用户明确忽略账单：inbox 标记 ignored，并 ack 原生缓冲 */
export async function ignoreAutoBill(eventId: string): Promise<void> {
  await updateAutoBillInboxStatus(eventId, 'ignored');
  ackPaymentNotificationById(eventId);
}

export const getNotifPermHintDateKey = (account: string) =>
  `${NOTIF_PERM_HINT_DATE_PREFIX}:${account}`;

/**
 * 通知使用权失效提示今天是否已展示过（读取失败时不打扰用户）
 */
async function hasNotifPermHintShownToday(account: string, today: string): Promise<boolean> {
  try {
    const shown = await AsyncStorage.getItem(getNotifPermHintDateKey(account));
    return shown === today;
  } catch (error) {
    console.error('Failed to read notification permission hint date', error);
    return true;
  }
}

async function markNotifPermHintShown(account: string, today: string): Promise<void> {
  try {
    await AsyncStorage.setItem(getNotifPermHintDateKey(account), today);
  } catch (error) {
    console.error('Failed to mark notification permission hint shown', error);
  }
}

/**
 * 轻量字符串哈希（djb2），用于账单原文去重
 */
export function hashText(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    // eslint-disable-next-line no-bitwise
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  // eslint-disable-next-line no-bitwise
  return `${text.length}_${(hash >>> 0).toString(36)}`;
}

async function getSeenHashes(account: string): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(getSeenHashesKey(account));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.error('Failed to load seen hashes', error);
    return [];
  }
}

async function markHashSeen(account: string, hash: string): Promise<void> {
  try {
    const seen = await getSeenHashes(account);
    if (seen.includes(hash)) return;
    seen.unshift(hash);
    await AsyncStorage.setItem(
      getSeenHashesKey(account),
      JSON.stringify(seen.slice(0, MAX_SEEN_HASHES))
    );
  } catch (error) {
    console.error('Failed to save seen hash', error);
  }
}

export function useAutoBookkeeping() {
  const [detectedBill, setDetectedBill] = useState<ParsedBill | null>(null);
  const [detectedEventId, setDetectedEventId] = useState<string | null>(null);
  // 恢复 inbox 中待确认账单时的队列（逐笔展示）
  const restoreQueueRef = useRef<{ eventId: string; parsedBill: ParsedBill }[]>([]);
  // 防抖：记录上次触发检测的内容与时间
  const lastDetectedRef = useRef<{ content: string; time: number } | null>(null);
  // 通知使用权丢失告警（开关开启但权限被系统回收时提醒用户）
  const [notificationPermissionWarning, setNotificationPermissionWarning] = useState(false);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', checkClipboard);

    // 首次加载检查一次
    checkClipboard(AppState.currentState);

    return () => {
      subscription.remove();
    };
  }, []);

  // 通知权限看门狗：App 回前台时检测开关开启但授权丢失的情况
  useEffect(() => {
    if (!isPaymentNotificationAvailable) return;

    const checkPermission = async () => {
      const account = await getActiveAccount();
      if (!account) {
        setNotificationPermissionWarning(false);
        return;
      }
      const enabled = await getAutoBillNotificationEnabled(account);
      if (!enabled) {
        setNotificationPermissionWarning(false);
        return;
      }
      const granted = await isNotificationListenerGranted();
      if (granted) {
        setNotificationPermissionWarning(false);
        return;
      }
      // 失效提示每天最多一次，避免每次回前台都打扰（授权恢复后不受影响）
      if (await hasNotifPermHintShownToday(account, todayStr())) return;
      setNotificationPermissionWarning(true);
    };

    checkPermission();

    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') checkPermission();
    });
    return () => subscription.remove();
  }, []);

  const checkClipboard = async (state: AppStateStatus) => {
    if (state !== 'active') return;

    try {
      const hasString = await Clipboard.hasStringAsync();
      if (!hasString) return;

      const content = await Clipboard.getStringAsync();
      if (!content || !content.trim()) return;

      // 防抖：同一内容在窗口期内不重复触发
      const last = lastDetectedRef.current;
      if (last && last.content === content && Date.now() - last.time < DEBOUNCE_MS) {
        return;
      }

      // 解析
      const result = traceSync('bill.parse', 'clipboard bill parse', () => billParser.parse(content));
      if (!result) return;

      // 去重：已识别/导入过的账单内容不再重复弹窗
      const hash = hashText(result.rawText.trim());
      const account = await getActiveAccount();
      if (account) {
        const seen = await getSeenHashes(account);
        if (seen.includes(hash)) return;
        await markHashSeen(account, hash);
      }

      lastDetectedRef.current = { content, time: Date.now() };
      setDetectedEventId(null);
      setDetectedBill(result);
    } catch (e) {
      console.log('Clipboard check failed (module might not be installed)', e);
    }
  };

  // 处理支付通知事件（Android 通知监听）：拼接来源前缀后走同一套解析/去重链路
  // 事件先写入持久化 inbox，用户确认/忽略后才 ack 原生缓冲，不在 finally 中提前 ack
  const handlePaymentNotification = async (event: PaymentNotificationEvent) => {
    console.log('[AutoBookkeeping] payment event received', event.source);

    try {
      // 开关实时读取：支持同一会话内切换开关立即生效
      const account = await getActiveAccount();
      const enabled = account ? await getAutoBillNotificationEnabled(account) : false;
      if (!account || !enabled) {
        console.log('[AutoBookkeeping] skipped: auto bill notification disabled');
        return;
      }

      // 事件级去重 ID 按账号持久化：处理前先加载到内存热缓存（同账号只读盘一次）
      await loadNotificationDedupState(account);

      const eventId = getPaymentEventId(event);
      const label = event.source === 'Alipay' ? '支付宝' : '微信';
      const content = `【${label}】${[event.title, event.text].filter(Boolean).join('\n')}`;

      const outcome = await withInboxLock(async () => {
        const inbox = await loadAutoBillInbox(account);
        const existing = inbox.find(item => item.eventId === eventId);
        if (existing) {
          console.log(
            '[AutoBookkeeping] skipped: event already in inbox',
            eventId,
            existing.status
          );
          return null;
        }

        // 去重：只针对同一条通知的重复送达（实时事件 + 缓冲兜底），不针对同额的不同笔支付
        if (markNotificationHandled(eventId, content, account)) {
          console.log('[AutoBookkeeping] skipped: duplicate notification', eventId);
          // 记录为已忽略，避免重启后重复弹窗；不 ack，保留在原生缓冲
          inbox.push({
            eventId,
            source: event.source,
            title: event.title ?? '',
            text: event.text ?? '',
            time: event.time ?? 0,
            parsedBill: null,
            status: 'ignored',
          });
          await saveAutoBillInbox(account, inbox);
          return null;
        }

        const result = traceSync('bill.parse', 'notification bill parse', () =>
          billParser.parse(content)
        );
        if (!result) {
          console.log('[AutoBookkeeping] skipped: parse failed', eventId);
          // 解析失败：保留在 inbox 供排查，不弹窗、不 ack
          inbox.push({
            eventId,
            source: event.source,
            title: event.title ?? '',
            text: event.text ?? '',
            time: event.time ?? 0,
            parsedBill: null,
            status: 'ignored',
          });
          await saveAutoBillInbox(account, inbox);
          return null;
        }

        // 账单日期取通知时间：App 被杀后延迟补记时，日期仍与真实支付时间一致
        if (event.time && Number.isFinite(event.time)) {
          const notifiedAt = new Date(event.time);
          if (!Number.isNaN(notifiedAt.getTime())) {
            result.date = notifiedAt;
          }
        }

        inbox.push({
          eventId,
          source: event.source,
          title: event.title ?? '',
          text: event.text ?? '',
          time: event.time ?? 0,
          parsedBill: result,
          status: 'awaiting_confirm',
        });
        await saveAutoBillInbox(account, inbox);
        return { eventId, parsedBill: result };
      });

      if (!outcome) return;
      console.log('[AutoBookkeeping] bill detected, showing dialog', outcome.parsedBill.source);
      setDetectedEventId(outcome.eventId);
      setDetectedBill(outcome.parsedBill);
    } catch (e) {
      console.error('[AutoBookkeeping] notification handling failed', e);
    }
  };

  useEffect(() => {
    if (!isPaymentNotificationAvailable) return;

    const subscription = addPaymentNotificationListener(handlePaymentNotification);

    let draining = false;
    // 兜底：拉取原生持久化缓冲（App 在后台 / RN 未就绪 / 进程被系统回收期间收到的通知）。
    // 原生层保证「先落盘再 emit」，所以这里能补回实时事件没送达的账单。
    const drainPending = async () => {
      if (draining) return;
      draining = true;
      try {
        const account = await getActiveAccount();
        const enabled = account ? await getAutoBillNotificationEnabled(account) : false;
        // 开关关闭时不去消费缓冲，避免用户关开关期间的通知被读空丢弃
        if (!account || !enabled) return;

        // 启动/回前台预加载已处理事件 ID 热缓存（同账号幂等）
        await loadNotificationDedupState(account);

        const pending = await getPendingPaymentNotifications();
        if (pending.length > 0) {
          console.log('[AutoBookkeeping] draining pending notifications', pending.length);
        }
        // 与持久化 inbox 比对，只处理 inbox 中不存在的事件（避免重复弹窗）
        const inbox = await loadAutoBillInbox(account);
        const knownEventIds = new Set(inbox.map(item => item.eventId));
        // 顺序处理：并发处理会让去重记录的读改写互相覆盖
        for (const event of pending) {
          const eventId = getPaymentEventId(event);
          if (knownEventIds.has(eventId)) continue;
          knownEventIds.add(eventId);
          await handlePaymentNotification(event);
        }
      } catch (e) {
        console.error('Failed to drain pending payment notifications', e);
      } finally {
        draining = false;
      }
    };

    drainPending();

    // 每次回前台补拉一次：后台期间的通知可能只落在原生缓冲里，实时 emit 未必能送达 JS
    const appStateSub = AppState.addEventListener('change', state => {
      if (state === 'active') drainPending();
    });

    return () => {
      subscription?.remove();
      appStateSub.remove();
    };
  }, []);

  // 重启/挂载后恢复 inbox 中待确认的账单弹窗（事件在用户确认/忽略前不会丢）
  useEffect(() => {
    if (!isPaymentNotificationAvailable) return;
    let cancelled = false;
    const restoreAwaitingConfirm = async () => {
      try {
        const account = await getActiveAccount();
        const enabled = account ? await getAutoBillNotificationEnabled(account) : false;
        if (cancelled || !account || !enabled) return;
        const inbox = await loadAutoBillInbox(account);
        const awaiting: { eventId: string; parsedBill: ParsedBill }[] = [];
        for (const item of inbox) {
          if (item.status === 'awaiting_confirm' && item.parsedBill) {
            awaiting.push({ eventId: item.eventId, parsedBill: item.parsedBill });
          }
        }
        if (cancelled || awaiting.length === 0) return;
        const [first, ...rest] = awaiting;
        restoreQueueRef.current = rest;
        setDetectedEventId(first.eventId);
        setDetectedBill(first.parsedBill);
      } catch (error) {
        console.error('Failed to restore awaiting auto bills', error);
      }
    };
    restoreAwaitingConfirm();
    return () => {
      cancelled = true;
    };
  }, []);

  const clearDetectedBill = useCallback(() => {
    const next = restoreQueueRef.current.shift();
    if (next) {
      setDetectedEventId(next.eventId);
      setDetectedBill(next.parsedBill);
      return;
    }
    setDetectedEventId(null);
    setDetectedBill(null);
  }, []);

  const dismissNotificationPermissionWarning = useCallback(async () => {
    setNotificationPermissionWarning(false);
    const account = await getActiveAccount();
    if (account) await markNotifPermHintShown(account, todayStr());
  }, []);

  return {
    detectedBill,
    detectedEventId,
    clearDetectedBill,
    notificationPermissionWarning,
    dismissNotificationPermissionWarning
  };
}
