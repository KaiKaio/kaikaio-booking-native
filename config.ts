// @deprecated 仅作构建期默认值兜底，新代码禁止 import，用 utils/serverConfig
export const BASE_URL = (process.env.EXPO_PUBLIC_API_BASE_URL || '').trim();
