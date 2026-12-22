const url = process.env.EXPO_PUBLIC_API_BASE_URL;

if (!__DEV__ && (!url || url.trim() === '' || url.trim().startsWith('http://'))) {
  throw new Error('[config] Release 构建必须使用 HTTPS，请检查 EXPO_PUBLIC_API_BASE_URL');
}

export const BASE_URL = url;
