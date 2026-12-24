// ===== Sentry 脱敏纯函数 =====
//
// 独立成文件便于单测，且不依赖 Sentry SDK 运行时：
// - hashUserIdentifier：用户标识单向哈希，同一用户稳定、不可逆推
// - redactEvent / redactBreadcrumb：事件与面包屑上报前的兜底脱敏

/** FNV-1a 32 位哈希，输出 8 位小写 hex 字符串（纯 JS 无依赖） */
export function hashUserIdentifier(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    // eslint-disable-next-line no-bitwise -- FNV-1a 算法必须用位运算（XOR/乘法取低 32 位）
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  // eslint-disable-next-line no-bitwise -- 转无符号 32 位再取 hex
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export interface RedactableUser {
  id?: string | number;
  username?: string;
  email?: string;
}

export interface RedactableEvent {
  user?: RedactableUser;
  request?: unknown;
}

export interface RedactableBreadcrumb {
  data?: Record<string, unknown>;
}

// 面包屑 data 中疑似凭据的键名（大小写不敏感）
const SENSITIVE_DATA_KEY_PATTERN = /token|authorization|cookie|password/i;

export function redactEvent<T extends RedactableEvent>(event: T): T {
  const target: RedactableEvent = event;
  const user = target.user;
  if (user) {
    // username/email 直接清除，不再上报原始值
    if (user.username) user.username = undefined;
    if (user.email) user.email = undefined;
    // 纯数字（含数字字符串）id 疑似原始用户 id；正常链路传入的是 8 位 hex 哈希，
    // 不做二次哈希以免 Sentry 用户关联断裂，仅对疑似原始 id 兜底哈希
    const id = user.id;
    if (typeof id === 'number' || (typeof id === 'string' && /^\d+$/.test(id))) {
      user.id = hashUserIdentifier(String(id));
    }
  }
  // request 的 headers/cookies/query_string 可能携带 token，整体清除
  target.request = undefined;
  return event;
}

export function redactBreadcrumb<T extends RedactableBreadcrumb>(breadcrumb: T): T {
  const data = breadcrumb.data as Record<string, unknown> | undefined;
  if (data) {
    for (const key of Object.keys(data)) {
      if (SENSITIVE_DATA_KEY_PATTERN.test(key)) {
        delete data[key];
      }
    }
  }
  return breadcrumb;
}
