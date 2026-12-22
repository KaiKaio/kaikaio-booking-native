// request.ts
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getBaseUrl, getBaseUrlOrNull, getApiUrl } from './utils/serverConfig';
import { resetToLogin } from './utils/navigationRef';
import {
  CATEGORIES_CACHE_STORAGE_KEY,
  LAST_SELECTED_DATE_STORAGE_KEY,
  // ACTIVE_ACCOUNT_STORAGE_KEY,
  BILL_MONTH_CACHE_PREFIX,
} from './utils/storage';
import {
  getAuthToken,
  getRefreshToken,
  setAuthToken,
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

let isRefreshing = false;
let refreshPromise: Promise<boolean> | null = null;

async function refreshAccessToken(): Promise<boolean> {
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
        return false;
      }

      console.log('开始刷新 token...');
      const response = await fetch(refreshUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          refreshToken
        })
      });

      if (!response.ok) {
        console.log('刷新 token 失败:', response.status);
        return false;
      }

      const data = await response.json();
      if (data.accessToken) {
        await setAuthToken(data.accessToken, data.refreshToken || undefined);
        console.log('token 刷新成功');
        return true;
      }

      return false;
    } catch (err) {
      console.error('刷新 token 异常:', err);
      return false;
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

  const token = await getAuthToken();

  const defaultHeaders = {
    'Content-Type': 'application/json',
    ...(token && !options.noAuth ? { Authorization: token } : {}),
    ...(options.headers || {}),
  };
  const finalOptions = {
    ...options,
    headers: defaultHeaders,
  };

  let fullUrl: string;
  if (url.startsWith('http')) {
    const urlOrigin = extractOrigin(url);
    if (!urlOrigin || urlOrigin !== getBaseUrl()) {
      throw new Error('请求地址与当前服务器不一致');
    }
    fullUrl = url;
  } else {
    fullUrl = getApiUrl(url);
  }

  const timeout = options.timeout || 10000; // 默认超时时间 10 秒
  const controller = new AbortController();
  finalOptions.signal = controller.signal;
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
        const refreshed = await refreshAccessToken();

        // 刷新成功
        if (refreshed) {
          // 更新本地存储 Token
          const newToken = await getAuthToken();

          // 刷新重试时重新取 token 和 fullUrl
          let retryFullUrl: string;
          if (url.startsWith('http')) {
            const retryOrigin = extractOrigin(url);
            if (!retryOrigin || retryOrigin !== getBaseUrl()) {
              throw new Error('请求地址与当前服务器不一致');
            }
            retryFullUrl = url;
          } else {
            retryFullUrl = getApiUrl(url);
          }

          // 重试构建 - 请求头
          const retryHeaders = {
            'Content-Type': 'application/json',
            ...(newToken && !options.noAuth ? { Authorization: newToken } : {}),
            ...(options.headers || {}),
          };
          console.log('Token 已刷新，重试请求:', url);

          // 重试请求
          const retryResponse = await fetch(retryFullUrl, {
            ...finalOptions,
            headers: retryHeaders,
          });
          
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
            console.log('Request Success (Retry):', url, retryResponse.status);
            return data;
          }
        }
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
      const keysToRemove = [
        CATEGORIES_CACHE_STORAGE_KEY,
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
    console.log('Request Success:', url);
    return data;
  } catch (err: any) {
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
