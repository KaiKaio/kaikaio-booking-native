import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  TOKEN_STORAGE_KEY,
  REFRESH_TOKEN_STORAGE_KEY,
  USER_CREDENTIALS_STORAGE_KEY,
} from './storage';

// SecureStore key
const AUTH_TOKEN_KEY = 'auth_token';
const REFRESH_TOKEN_KEY = 'auth_refresh_token';
const STORED_ACCOUNT_KEY = 'stored_account';

export async function getAuthToken(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(AUTH_TOKEN_KEY);
  } catch (err) {
    console.warn('[authStorage] 读取 token 失败', err);
    return null;
  }
}

export async function setAuthToken(token: string, refreshToken?: string): Promise<void> {
  try {
    await SecureStore.setItemAsync(AUTH_TOKEN_KEY, token);
    if (refreshToken) {
      await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, refreshToken);
    }
  } catch (err) {
    console.warn('[authStorage] 保存 token 失败', err);
  }
}

export async function getRefreshToken(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(REFRESH_TOKEN_KEY);
  } catch (err) {
    console.warn('[authStorage] 读取 refresh token 失败', err);
    return null;
  }
}

export async function clearAuthToken(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(AUTH_TOKEN_KEY);
  } catch (err) {
    console.warn('[authStorage] 清除 token 失败', err);
  }
  try {
    await SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY);
  } catch (err) {
    console.warn('[authStorage] 清除 refresh token 失败', err);
  }
}

export async function getStoredAccount(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(STORED_ACCOUNT_KEY);
  } catch (err) {
    console.warn('[authStorage] 读取账号失败', err);
    return null;
  }
}

export async function setStoredAccount(account: string): Promise<void> {
  try {
    await SecureStore.setItemAsync(STORED_ACCOUNT_KEY, account);
  } catch (err) {
    console.warn('[authStorage] 保存账号失败', err);
  }
}

export async function clearStoredAccount(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(STORED_ACCOUNT_KEY);
  } catch (err) {
    console.warn('[authStorage] 清除账号失败', err);
  }
}

/**
 * 迁移旧版本保存在 AsyncStorage 中的认证数据到 SecureStore。
 * 任何失败都不抛出，调用方可继续执行。
 */
export async function migrateLegacyAuth(): Promise<void> {
  try {
    const legacyToken = await AsyncStorage.getItem(TOKEN_STORAGE_KEY);
    const legacyRefreshToken = await AsyncStorage.getItem(REFRESH_TOKEN_STORAGE_KEY);
    if (legacyToken) {
      const existingToken = await SecureStore.getItemAsync(AUTH_TOKEN_KEY);
      if (!existingToken) {
        await SecureStore.setItemAsync(AUTH_TOKEN_KEY, legacyToken);
        if (legacyRefreshToken) {
          await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, legacyRefreshToken);
        }
      }
      await AsyncStorage.removeItem(TOKEN_STORAGE_KEY);
      await AsyncStorage.removeItem(REFRESH_TOKEN_STORAGE_KEY);
    }
  } catch (err) {
    console.warn('[authStorage] 迁移旧 token 失败', err);
  }

  try {
    const rawCredentials = await AsyncStorage.getItem(USER_CREDENTIALS_STORAGE_KEY);
    if (rawCredentials) {
      const parsed = JSON.parse(rawCredentials);
      if (parsed?.account) {
        await SecureStore.setItemAsync(STORED_ACCOUNT_KEY, String(parsed.account));
      }
    }
  } catch (err) {
    console.warn('[authStorage] 迁移旧账号失败', err);
  } finally {
    try {
      await AsyncStorage.removeItem(USER_CREDENTIALS_STORAGE_KEY);
    } catch (err) {
      console.warn('[authStorage] 清除旧凭据失败', err);
    }
  }
}
