import AsyncStorage from '@react-native-async-storage/async-storage';
import { UserSession } from '../services/user';
import {
  LAST_SELECTED_DATE_STORAGE_KEY,
  clearAllUserBillMonthCaches,
  clearUserCategoriesCache,
  getActiveAccount,
} from './storage';
import { clearAuthToken, clearStoredAccount } from './authStorage';

export interface SessionTokenPayload {
  userid?: string | number;
  exp?: number;
  iat?: number;
  jti?: string;
  [key: string]: unknown;
}

/**
 * 解析 JWT payload（不验签，仅用于读取 exp/jti 等声明）。
 * 解析失败返回 null，不抛错。
 */
export function decodeJwtPayload(token: string | null | undefined): SessionTokenPayload | null {
  if (!token) return null;
  const segments = token.split('.');
  if (segments.length < 2) return null;

  const atobFn = (globalThis as any).atob;
  if (typeof atobFn !== 'function') return null;

  try {
    const base64 = segments[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const binary = atobFn(padded);
    const json = decodeURIComponent(
      binary
        .split('')
        .map((ch: string) => `%${ch.charCodeAt(0).toString(16).padStart(2, '0')}`)
        .join('')
    );
    const payload = JSON.parse(json);
    return payload && typeof payload === 'object' ? (payload as SessionTokenPayload) : null;
  } catch {
    return null;
  }
}

/**
 * 服务端返回的会话时间为无时区的本地时间字符串（YYYY-MM-DD HH:mm:ss）。
 * 依次按「设备本地时区 / 服务端常用 UTC+8 / UTC」解析，兼容不同时区环境。
 */
function parseServerTime(value: string | null | undefined): number[] {
  if (!value) return [];
  const trimmed = value.trim();
  if (!trimmed) return [];

  const isoLike = trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T');
  const candidates = [isoLike, `${isoLike}+08:00`, `${isoLike}Z`];
  const result: number[] = [];
  for (const candidate of candidates) {
    const ms = Date.parse(candidate);
    if (!Number.isNaN(ms) && !result.includes(ms)) {
      result.push(ms);
    }
  }
  return result;
}

/**
 * 判断某个会话是否为当前设备：
 * 1. token 与会话均带 jti 时直接比对；
 * 2. 否则用 token 的 exp 与会话 expires_at 比对（服务端按 token 的 exp 落库）。
 */
export function isCurrentSession(
  session: UserSession,
  payload: SessionTokenPayload | null
): boolean {
  if (!payload) return false;
  if (payload.jti && session.jti && payload.jti === session.jti) {
    return true;
  }
  if (typeof payload.exp === 'number') {
    const expMs = payload.exp * 1000;
    return parseServerTime(session.expires_at).some(ms => Math.abs(ms - expMs) < 1000);
  }
  return false;
}

export function findCurrentSessionId(
  sessions: UserSession[],
  payload: SessionTokenPayload | null
): number | null {
  const current = sessions.find(session => isCurrentSession(session, payload));
  return current ? current.id : null;
}

/** 展示用时间：YYYY-MM-DD HH:mm */
export function formatSessionTime(value: string | null | undefined): string {
  if (!value) return '未知';
  const trimmed = value.trim();
  if (!trimmed) return '未知';
  return trimmed.length >= 16 ? trimmed.slice(0, 16) : trimmed;
}

/**
 * 清理本地登录态（保留当前账号的离线账单，重新登录后自动恢复）。
 * 401 集中处理与主动退出共用同一套清理语义。
 */
export async function clearLocalSessionData(): Promise<void> {
  const currentAccount = await getActiveAccount();

  await clearAuthToken();
  await clearStoredAccount();
  await AsyncStorage.multiRemove([LAST_SELECTED_DATE_STORAGE_KEY]);
  await clearAllUserBillMonthCaches();
  await clearUserCategoriesCache();

  // 注意: 不清除 pending_bills_user:{account} 的数据
  // 用户重新登录时会自动恢复
  if (currentAccount) {
    console.log(`已退出登录,保留了 ${currentAccount} 的离线账单数据`);
  }
}
