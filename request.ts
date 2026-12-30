// request.ts
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getBaseUrl, getBaseUrlOrNull, getApiUrl } from './utils/serverConfig';
import { resetToLogin } from './utils/navigationRef';
import {
  LAST_SELECTED_DATE_STORAGE_KEY,
  // ACTIVE_ACCOUNT_STORAGE_KEY,
  BILL_MONTH_CACHE_PREFIX,
  clearUserCategoriesCache,
} from './utils/storage';
import {
  getAuthToken,
  getRefreshToken,
  setAuthTokenPair,
  clearAuthToken,
  clearStoredAccount,
} from './utils/authStorage';

function extractOrigin(fullUrl: string): string | null {
  const match = fullUrl.match(/^(https?):\/\/([^/?#]+)/i);
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  let authority = match[2];
  const atIndex = authority.lastIndexOf('@');
  if (atIndex !== -1) {
    authority = authority.slice(atIndex + 1);
  }
  authority = authority.toLowerCase();
  if (scheme === 'http' && authority.endsWith(':80')) {
    authority = authority.slice(0, -3);
  } else if (scheme === 'https' && authority.endsWith(':443')) {
    authority = authority.slice(0, -4);
  }
  return `${scheme}://${authority}`;
}

/**
 * 解析并校验请求地址：绝对 URL 必须与当前服务器同源，相对路径拼到当前 baseUrl。
 * 抛错文案保持不变（'请求地址与当前服务器不一致' / getApiUrl 自身校验错误）。
 */
export function resolveRequestUrl(url: string): string {
  if (url.startsWith('http')) {
    const urlOrigin = extractOrigin(url);
    if (!urlOrigin || urlOrigin !== getBaseUrl()) {
      throw new Error('请求地址与当前服务器不一致');
    }
    return url;
  }
  return getApiUrl(url);
}

export class ApiBusinessError extends Error {
  code: number;
  data?: any;
  constructor(code: number, message: string, data?: any) {
    super(message);
    this.name = 'ApiBusinessError';
    this.code = code;
    this.data = data;
  }
}

/** 从任意抛错中取业务码：优先 ApiBusinessError 实例，兼容跨模块/测试 mock 的同形对象 */
export function getApiBusinessErrorCode(error: unknown): number | null {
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

export function isApiBusinessErrorCode(error: unknown, code: number): boolean {
  return getApiBusinessErrorCode(error) === code;
}

function assertBusinessCode(data: any, raw?: boolean): void {
  if (raw === true) return;
  // code: 0 来自 4000 远程透传接口（login/logout/register 等），与 200 同为成功码
  if (data && typeof data === 'object' && typeof data.code === 'number' && data.code !== 200 && data.code !== 0) {
    throw new ApiBusinessError(data.code, data.msg || '请求失败', data.data);
  }
}

const REFRESH_TIMEOUT = 10000;

let isRefreshing = false;
let refreshPromise: Promise<'ok' | 'auth_failed' | 'network_failed'> | null = null;

function extractRefreshTokens(data: any): { accessToken: string | null; newRefreshToken: string | null } {
  const pickFirstNonEmpty = (...candidates: unknown[]): string | null => {
    for (const value of candidates) {
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim();
      }
    }
    return null;
  };
  return {
    accessToken: pickFirstNonEmpty(data?.accessToken, data?.token, data?.data?.accessToken),
    newRefreshToken: pickFirstNonEmpty(data?.refreshToken, data?.data?.refreshToken),
  };
}

export async function refreshAccessToken(): Promise<'ok' | 'auth_failed' | 'network_failed'> {
  if (isRefreshing && refreshPromise) {
    return refreshPromise;
  }

  isRefreshing = true;
  refreshPromise = (async () => {
    try {
      const refreshUrl = getApiUrl('/api/user/refresh');
      const refreshToken = await getRefreshToken();
      if (!refreshToken) {
        console.log('没有 refreshToken，无法刷新');
        return 'auth_failed';
      }

      console.log('开始刷新 token...');
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), REFRESH_TIMEOUT);
      let response: Response;
      try {
        response = await fetch(refreshUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            refreshToken
          }),
          signal: controller.signal,
        });
      } catch (err) {
        console.error('刷新 token 异常:', err);
        return 'network_failed';
      } finally {
        clearTimeout(timeoutId);
      }

      if (response.status === 401 || response.status === 403) {
        console.log('刷新 token 认证失败:', response.status);
        return 'auth_failed';
      }

      if (!response.ok) {
        console.log('刷新 token 失败:', response.status);
        return 'network_failed';
      }

      let data: any;
      try {
        data = await response.json();
      } catch (err) {
        console.error('刷新 token 响应解析失败:', err);
        return 'network_failed';
      }

      if (typeof data?.code === 'number' && data.code !== 200 && data.code !== 0) {
        if (data.code === 401 || data.code === 403) {
          console.log('刷新 token 业务认证失败:', data.code);
          return 'auth_failed';
        }
        console.warn('刷新 token 业务失败:', data.code, data?.msg);
        return 'network_failed';
      }

      const { accessToken, newRefreshToken } = extractRefreshTokens(data);
      if (!accessToken) {
        console.warn('刷新 token 响应缺少 accessToken');
        return 'network_failed';
      }

      await setAuthTokenPair(accessToken, newRefreshToken || refreshToken);
      console.log('token 刷新成功');
      return 'ok';
    } finally {
      isRefreshing = false;
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

export default async function request(url: string, options: any = {}) {
  if (!getBaseUrlOrNull()) {
    throw new Error('SERVER_NOT_CONFIGURED');
  }

  // 先解析并校验请求地址，再读取 token 并组装 Authorization 头
  const fullUrl = resolveRequestUrl(url);

  const token = await getAuthToken();

  const isFormData = options.body instanceof FormData;
  const defaultHeaders = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(token && !options.noAuth ? { Authorization: token } : {}),
    ...(options.headers || {}),
  };
  const finalOptions = {
    ...options,
    headers: defaultHeaders,
  };

  const timeout = options.timeout || 10000; // 默认超时时间 10 秒
  const controller = new AbortController();
  // 外部可传入 signal 取消在途请求；与内部超时 signal 合并（运行时不支持 AbortSignal.any 时退化为仅内部信号）
  const abortSignalAny = (AbortSignal as any).any;
  finalOptions.signal =
    options.signal && typeof abortSignalAny === 'function'
      ? abortSignalAny.call(AbortSignal, [options.signal, controller.signal])
      : controller.signal;
  let timeoutId: NodeJS.Timeout | number | undefined;
  try {
    timeoutId = setTimeout(() => {
      controller.abort();
    }, timeout);
    console.log('Request Start:', options.method || 'GET', url);
    const response = await fetch(fullUrl, finalOptions);
    clearTimeout(timeoutId);

    // 处理 401 Token 过期、未授权等
    if (response.status === 401) {

      // 是否为刷新请求标识 - isRefreshRequest（按 path 比较，不比较完整 URL）
      const isRefreshRequest = url === '/api/user/refresh';
      
      // 如果不是刷新请求
      if (!isRefreshRequest) {
        // 尝试刷新 Token
        const refreshResult = await refreshAccessToken();

        // 刷新成功
        if (refreshResult === 'ok') {
          // 刷新重试时先解析并校验地址，再重新取 token 并拼头
          const retryFullUrl = resolveRequestUrl(url);
          // 更新本地存储 Token
          const newToken = await getAuthToken();

          // 重试构建 - 请求头
          const retryHeaders = {
            ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
            ...(newToken && !options.noAuth ? { Authorization: newToken } : {}),
            ...(options.headers || {}),
          };
          console.log('Token 已刷新，重试请求:', url);

          // 重试请求 - 使用独立超时
          const retryController = new AbortController();
          const retryTimeout = options.timeout || 10000;
          let retryTimeoutId: NodeJS.Timeout | number | undefined;
          try {
            retryTimeoutId = setTimeout(() => {
              retryController.abort();
            }, retryTimeout);
            const retryResponse = await fetch(retryFullUrl, {
              ...finalOptions,
              headers: retryHeaders,
              signal: retryController.signal,
            });
            clearTimeout(retryTimeoutId);

            // 处理重试结果
            if (!retryResponse.ok) {
              if (retryResponse.status === 401) {
                console.log('重试仍然 401 ');
              } else {
                let msg = '服务器错误';
                try {
                  const errData = await retryResponse.json();
                  msg = errData.msg || msg;
                } catch (err: any) {
                  console.error(err, 'retry response parse error');
                }
                throw new Error(msg);
              }
            } else {
              const data = await retryResponse.json();
              assertBusinessCode(data, options.raw);
              console.log('Request Success (Retry):', url, retryResponse.status);
              return data;
            }
          } finally {
            if (retryTimeoutId) clearTimeout(retryTimeoutId);
          }
        } else if (refreshResult === 'network_failed') {
          // 刷新因网络/超时失败：保留会话，不清理任何本地数据，不跳转登录
          throw new Error('NETWORK_UNAVAILABLE');
        }
        // refreshResult === 'auth_failed' 或重试仍 401：走清会话 + 跳登录路径
      }
  
      // 到此处表示 刷新请求也失败 401 了
      let msg = '登录过期，请重新登录'; // 预先构建好默认提示语
      try {
        const errData = await response.json();
        console.log('401 refresh failed:', url, response.status);
        if (errData?.msg) {
          msg = errData.msg;
        }
      } catch (e) {
        console.log('401 refresh failed (Parse Error):', url, response.status);
      }

      // 以下为 401 需要清除本地存储的 Key
      await clearAuthToken();
      await clearStoredAccount();
      await clearUserCategoriesCache();
      const keysToRemove = [
        LAST_SELECTED_DATE_STORAGE_KEY,
      ];

      // 获取出当前存在的所有 Key
      const allKeys = await AsyncStorage.getAllKeys();

      // 过滤出所有账单月份缓存 Key，例如：bills_month_cache_2026-06
      const monthCacheKeys = allKeys.filter(key =>
        key.startsWith(BILL_MONTH_CACHE_PREFIX)
      );

      // 将账单月份缓存 Key 添加到待移除列表
      keysToRemove.push(...monthCacheKeys);

      // 清除所有待移除的 Key
      await AsyncStorage.multiRemove(keysToRemove);

      console.log('401: 已清除认证数据,保留离线账单数据');

      // 重置导航栈到登录页（不能用 navigate 叠加页面，否则旧 Main 不卸载会持续发请求）
      resetToLogin();
      throw new Error(msg);
    }

    if (!response.ok) {
      let msg = '服务器错误';
      try {
        console.log('Request Error Response:', url, response.status);
        const errData = await response.json();
        msg = errData.msg || msg;
        console.log('Request Error Data:', url, response.status, msg);
      } catch (err: any) {
        console.error(err, '!response.ok')
      }
      throw new Error(msg);
    }
    const data = await response.json();
    assertBusinessCode(data, options.raw);
    console.log('Request Success:', url);
    return data;
  } catch (err: any) {
    if (err instanceof ApiBusinessError) {
      throw err;
    }

    console.error(err, 'Rquest Error')

    if (err?.message === 'NETWORK_UNAVAILABLE' || err?.message === 'REQUEST_TIMEOUT') {
      throw err;
    }

    if (err.name === 'AbortError') {
      throw new Error('REQUEST_TIMEOUT');
    }

    if (err instanceof TypeError && err.message.includes('Network request failed')) {
      throw new Error('NETWORK_UNAVAILABLE');
    }

    const errorMsg = err instanceof Error ? err.message : '网络错误';
    throw new Error(errorMsg);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}
