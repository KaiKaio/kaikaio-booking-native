import AsyncStorage from '@react-native-async-storage/async-storage';

// 以下三个 key 仅用于旧数据迁移（authStorage.migrateLegacyAuth），新代码禁止直接读写
export const TOKEN_STORAGE_KEY = 'token';
export const REFRESH_TOKEN_STORAGE_KEY = 'refresh_token';
export const USER_CREDENTIALS_STORAGE_KEY = 'user_credentials';
export const LAST_SELECTED_DATE_STORAGE_KEY = 'lastSelectedDate';
export const PENDING_BILLS_STORAGE_KEY = 'pendingOptimisticBills';
export const CATEGORIES_CACHE_STORAGE_KEY = 'categories_cache';
export const ACTIVE_ACCOUNT_STORAGE_KEY = 'active_account';
export const KEEP_LAST_DATE_STORAGE_KEY = 'keepLastDate';

// 支付通知自动记账开关（按用户隔离）
const AUTO_BILL_NOTIFICATION_PREFIX = 'auto_bill_notification_enabled';

export const getAutoBillNotificationKey = (account: string) =>
  `${AUTO_BILL_NOTIFICATION_PREFIX}:${account}`;

export const BILL_MONTH_CACHE_PREFIX = 'bills_month_cache_';
const LEGACY_BILL_CACHE_PREFIX = 'bills_cache_';
const LEGACY_BILL_META_PREFIX = 'bills_meta_';

// 用户隔离的离线账单存储 key 前缀
const PENDING_BILLS_USER_PREFIX = 'pending_bills_user';

// 用户隔离的离线操作日志 key 前缀
export const OFFLINE_OPS_USER_PREFIX = 'offline_ops_user';
export const getOfflineOpsKey = (account: string) => `${OFFLINE_OPS_USER_PREFIX}:${account}`;

export const getBillMonthCacheKey = (month: string) => `${BILL_MONTH_CACHE_PREFIX}${month}`;

// bookId=0 保持原 key 格式，兼容默认账本历史缓存；非默认账本按 bookId 隔离
export const getBillMonthCacheKeyForAccount = (
  account: string,
  month: string,
  bookId: number = 0
) =>
  bookId > 0
    ? `${BILL_MONTH_CACHE_PREFIX}${account}:${bookId}:${month}`
    : `${BILL_MONTH_CACHE_PREFIX}${account}:${month}`;

/**
 * 清除所有用户的月度账单缓存（包含遗留全局 key 与新账号 key）
 */
export async function clearAllUserBillMonthCaches(): Promise<void> {
  const allKeys = await AsyncStorage.getAllKeys();
  const monthCacheKeys = allKeys.filter(key =>
    key.startsWith(BILL_MONTH_CACHE_PREFIX)
  );
  if (monthCacheKeys.length > 0) {
    await AsyncStorage.multiRemove(monthCacheKeys);
  }
}

export const getCategoriesCacheKey = (account: string) => `categories_cache:${account}`;

/**
 * 清除分类缓存
 * account 为空：删除遗留字面 key + 所有账号前缀 key
 * account 非空：只删除该账号 key 与遗留字面 key
 */
export async function clearUserCategoriesCache(account?: string | null): Promise<void> {
  const keysToRemove = [CATEGORIES_CACHE_STORAGE_KEY];
  if (account) {
    keysToRemove.push(getCategoriesCacheKey(account));
  } else {
    const allKeys = await AsyncStorage.getAllKeys();
    keysToRemove.push(
      ...allKeys.filter(key => key.startsWith('categories_cache:'))
    );
  }
  await AsyncStorage.multiRemove(Array.from(new Set(keysToRemove)));
}

/**
 * 获取当前用户的待同步账单存储 key
 */
export function getUserPendingBillsKey(account: string): string {
  return `${PENDING_BILLS_USER_PREFIX}:${account}`;
}

/**
 * 获取当前活跃账号
 */
export async function getActiveAccount(): Promise<string | null> {
  return await AsyncStorage.getItem(ACTIVE_ACCOUNT_STORAGE_KEY);
}

/**
 * 保存用户隔离的待同步账单
 */
export async function saveUserPendingBills(
  account: string,
  bills: any[]
): Promise<void> {
  const key = getUserPendingBillsKey(account);
  await AsyncStorage.setItem(key, JSON.stringify(bills));
}

/**
 * 获取用户隔离的待同步账单
 */
export async function getUserPendingBills(account: string): Promise<any[]> {
  const key = getUserPendingBillsKey(account);
  const data = await AsyncStorage.getItem(key);
  return data ? JSON.parse(data) : [];
}

/**
 * 清除指定用户的待同步账单
 */
export async function removeUserPendingBills(account: string): Promise<void> {
  const key = getUserPendingBillsKey(account);
  await AsyncStorage.removeItem(key);
}

/**
 * 清除所有用户的待同步账单（用于清理遗留数据）
 */
export async function clearAllUserPendingBills(): Promise<void> {
  const allKeys = await AsyncStorage.getAllKeys();
  const pendingKeys = allKeys.filter(key =>
    key.startsWith(`${PENDING_BILLS_USER_PREFIX}:`)
  );
  if (pendingKeys.length > 0) {
    await AsyncStorage.multiRemove(pendingKeys);
  }
}

export async function clearUserLocalData() {
  const allKeys = await AsyncStorage.getAllKeys();
  const dynamicKeys = allKeys.filter(
    key =>
      key.startsWith(BILL_MONTH_CACHE_PREFIX) ||
      key.startsWith('categories_cache:') ||
      key.startsWith(LEGACY_BILL_CACHE_PREFIX) ||
      key.startsWith(LEGACY_BILL_META_PREFIX) ||
      key.startsWith('category_usage_lru:') ||
      key.startsWith('clipboard_seen_hashes:') ||
      key.startsWith('auto_bill_notification_enabled:') ||
      key.startsWith('notif_perm_hint_date:') ||
      key.startsWith('recurring_bills_user:') ||
      key.startsWith('bill_templates_user:') ||
      key.startsWith('reminder_settings_user:') ||
      key.startsWith('bookkeeping_habit:') ||
      key.startsWith('missed_hint_date:') ||
      key.startsWith('streak_cache_user:') ||
      key.startsWith('motivation_enabled_user:') ||
      key.startsWith('budget_list_cache_user:') ||
      key.startsWith('budget_progress_cache_user:') ||
      key.startsWith('budget_hint_user:') ||
      key.startsWith('config_sync_since_user:') ||
      key.startsWith('config_sync_meta_user:') ||
      key.startsWith('config_sync_tombstones_user:') ||
      key.startsWith('config_sync_dirty_user:') ||
      key.startsWith('config_sync_dirty_ver_user:') ||
      key.startsWith('offline_ops_user:') ||
      key.startsWith('current_book_user:')
  );

  const fixedKeys = [
    LAST_SELECTED_DATE_STORAGE_KEY,
    PENDING_BILLS_STORAGE_KEY, // 保留旧的兼容,后续会清理
    CATEGORIES_CACHE_STORAGE_KEY,
    ACTIVE_ACCOUNT_STORAGE_KEY,
  ];

  const keysToRemove = Array.from(new Set([...fixedKeys, ...dynamicKeys]));
  if (keysToRemove.length > 0) {
    await AsyncStorage.multiRemove(keysToRemove);
  }

  const { clearAuthToken, clearStoredAccount } = await import('./authStorage');
  await clearAuthToken();
  await clearStoredAccount();
}

export async function getKeepLastDate(): Promise<boolean> {
  const value = await AsyncStorage.getItem(KEEP_LAST_DATE_STORAGE_KEY);
  return value === null ? true : value === 'true';
}

export async function setKeepLastDate(value: boolean): Promise<void> {
  await AsyncStorage.setItem(KEEP_LAST_DATE_STORAGE_KEY, String(value));
}

/**
 * 获取支付通知自动记账开关
 */
export async function getAutoBillNotificationEnabled(account: string): Promise<boolean> {
  const value = await AsyncStorage.getItem(getAutoBillNotificationKey(account));
  return value === 'true';
}

/**
 * 设置支付通知自动记账开关
 */
export async function setAutoBillNotificationEnabled(
  account: string,
  value: boolean
): Promise<void> {
  await AsyncStorage.setItem(getAutoBillNotificationKey(account), String(value));
}
