import { ApiBusinessError } from '../request';
import type { TrashBill } from '../types/bill';

/** 回收站保留天数（与后端 TRASH_RETENTION_DAYS 一致） */
export const TRASH_RETENTION_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const TZ_OFFSET_RE = /(Z|[+-]\d{2}:?\d{2})$/i;

/**
 * 解析服务端时间（YYYY-MM-DD HH:mm:ss 无时区或带时区 ISO 字符串）为毫秒时间戳。
 * 无时区字符串优先按设备本地时间解析，失败时回退 UTC+8；解析失败返回 null。
 */
export function parseServerDateTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;

  const isoLike = trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T');
  const candidates = TZ_OFFSET_RE.test(isoLike) ? [isoLike] : [isoLike, `${isoLike}+08:00`];
  for (const candidate of candidates) {
    const ms = Date.parse(candidate);
    if (!Number.isNaN(ms)) return ms;
  }
  return null;
}

/**
 * 计算回收站账单剩余保留天数（向上取整，最小 0）。
 * 优先使用服务端 expire_at；缺失时按 deleted_at + 30 天兜底；无法解析返回 null。
 */
export function getTrashRemainingDays(
  bill: Pick<TrashBill, 'deleted_at' | 'expire_at'>,
  now: number = Date.now()
): number | null {
  let expireMs = parseServerDateTime(bill.expire_at);
  if (expireMs == null) {
    const deletedMs = parseServerDateTime(bill.deleted_at);
    if (deletedMs == null) return null;
    expireMs = deletedMs + TRASH_RETENTION_DAYS * DAY_MS;
  }
  return Math.max(0, Math.ceil((expireMs - now) / DAY_MS));
}

/** 展示用时间：YYYY-MM-DD HH:mm（同 formatSessionTime） */
export function formatTrashTime(value: string | null | undefined): string {
  if (!value) return '未知';
  const trimmed = String(value).trim();
  if (!trimmed) return '未知';
  return trimmed.length >= 16 ? trimmed.slice(0, 16) : trimmed;
}

/** 展示用账单日期：YYYY-MM-DD */
export function formatTrashBillDate(value: string | null | undefined): string {
  if (!value) return '未知';
  const trimmed = String(value).trim();
  if (!trimmed) return '未知';
  return trimmed.slice(0, 10);
}

function getBusinessErrorCode(error: unknown): number | null {
  if (error instanceof ApiBusinessError) return error.code;
  // 兼容跨模块实例/测试 mock：按 name + code 识别业务错误
  if (
    error &&
    typeof error === 'object' &&
    (error as any).name === 'ApiBusinessError' &&
    typeof (error as any).code === 'number'
  ) {
    return (error as any).code;
  }
  return null;
}

/** 是否为指定业务码错误（如 410 超过保留期、404 不存在、400 非法操作） */
export function isTrashBusinessError(error: unknown, code: number): boolean {
  return getBusinessErrorCode(error) === code;
}

/**
 * 回收站操作错误文案：
 * - 410 超过 30 天保留期、404 不存在/无权、400 非法操作优先透传服务端文案；
 * - 网络/超时归一为可读提示。
 */
export function formatTrashError(error: unknown, fallback: string): string {
  const code = getBusinessErrorCode(error);
  const message = error instanceof Error ? error.message : '';
  if (code === 410) {
    return message || `账单已超过${TRASH_RETENTION_DAYS}天保留期，无法恢复`;
  }
  if (code === 404) {
    return message || '账单不存在或无权操作';
  }
  if (code === 400) {
    return message || '参数错误';
  }
  if (message === 'NETWORK_UNAVAILABLE') {
    return '网络不可用，请检查网络后重试';
  }
  if (message === 'REQUEST_TIMEOUT') {
    return '请求超时，请稍后重试';
  }
  return message || fallback;
}
