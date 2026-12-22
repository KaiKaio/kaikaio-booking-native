import AsyncStorage from '@react-native-async-storage/async-storage';
import { clearPublicKey } from './encryption';

const SERVER_ADDRESS_KEY = 'server_address';
const SERVER_INSECURE_KEY = 'server_insecure';

// 服务器地址的唯一运行时真相源（单一地址，不做多服务器列表）
let baseUrl: string | null = null;
let serverInsecure = false;
let loaded = false;

const SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//;

function isValidIPv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  return parts.every(part => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const value = Number(part);
    return value >= 0 && value <= 255;
  });
}

function normalizeIPv4(host: string): string {
  return host.split('.').map(part => String(Number(part))).join('.');
}

function isValidIPv6(addr: string): boolean {
  if (!addr || !addr.includes(':')) return false;
  if (!/^[0-9a-fA-F:.]+$/.test(addr)) return false;

  const doubleColonMatches = addr.match(/::/g);
  if (doubleColonMatches && doubleColonMatches.length > 1) return false;

  const hasDoubleColon = addr.includes('::');
  const sides = hasDoubleColon ? addr.split('::') : [addr];
  if (sides.length > 2) return false;

  const countGroups = (side: string, allowIPv4Last: boolean): number | null => {
    if (side === '') return 0;
    const groups = side.split(':');
    let count = 0;
    for (let i = 0; i < groups.length; i++) {
      const group = groups[i];
      if (group === '') return null;
      if (group.includes('.')) {
        if (!allowIPv4Last || i !== groups.length - 1) return null;
        if (!isValidIPv4(group)) return null;
        count += 2;
      } else if (/^[0-9a-fA-F]{1,4}$/.test(group)) {
        count += 1;
      } else {
        return null;
      }
    }
    return count;
  };

  const leftCount = countGroups(sides[0], !hasDoubleColon);
  if (leftCount === null) return false;
  if (!hasDoubleColon) return leftCount === 8;

  const rightCount = countGroups(sides[1] ?? '', true);
  if (rightCount === null) return false;
  return leftCount + rightCount < 8;
}

function normalizeNonBracketHost(hostRaw: string): string {
  const host = hostRaw.toLowerCase();
  if (!host) throw new Error('地址格式不正确');

  // 纯数字和点组成的主机名必须是合法 IPv4（避免把 999.1.1.1 当成域名）
  if (/^[0-9.]+$/.test(host)) {
    if (!isValidIPv4(host)) throw new Error('地址格式不正确');
    return normalizeIPv4(host);
  }

  if (host.length > 253) throw new Error('地址格式不正确');
  const labels = host.split('.');
  const labelRe = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
  if (labels.some(label => !labelRe.test(label))) {
    throw new Error('地址格式不正确');
  }
  return host;
}

/**
 * 将用户输入规范化为 origin（scheme + host + 可选非默认端口）。
 * 规则：
 * - trim；空则抛错
 * - 无 scheme 补 https://；只接受 http / https
 * - 去掉末尾斜杠；路径恰好为 /api 时忽略（常见手误）
 * - 仅允许无路径或根路径；其它路径前缀抛错
 * - host 支持域名、IPv4、带方括号的 IPv6
 * - 端口 1-65535
 */
export function normalizeBaseUrl(input: string): string {
  if (typeof input !== 'string') throw new Error('地址不能为空');
  const trimmed = input.trim();
  if (!trimmed) throw new Error('地址不能为空');

  const hasScheme = SCHEME_RE.test(trimmed);
  const candidate = hasScheme ? trimmed : `https://${trimmed}`;

  const schemeMatch = candidate.match(SCHEME_RE);
  if (!schemeMatch) throw new Error('地址格式不正确');
  const scheme = schemeMatch[1].toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') {
    throw new Error('仅支持 http 或 https');
  }

  const rest = candidate.slice(schemeMatch[0].length);
  if (!rest) throw new Error('地址格式不正确');

  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  const pathAndMore = authorityEnd === -1 ? '' : rest.slice(authorityEnd);

  if (!authority) throw new Error('地址格式不正确');
  if (authority.includes('@')) throw new Error('地址格式不正确');

  let hostRaw = '';
  let portStr: string | undefined;
  let bracketed = false;

  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']');
    if (closeIdx === -1) throw new Error('地址格式不正确');
    hostRaw = authority.slice(0, closeIdx + 1);
    bracketed = true;
    const after = authority.slice(closeIdx + 1);
    if (after !== '') {
      if (!after.startsWith(':')) throw new Error('地址格式不正确');
      portStr = after.slice(1);
    }
  } else {
    const firstColon = authority.indexOf(':');
    if (firstColon !== -1) {
      if (authority.indexOf(':', firstColon + 1) !== -1) {
        // 未加方括号的 IPv6 或包含多个冒号
        throw new Error('地址格式不正确');
      }
      hostRaw = authority.slice(0, firstColon);
      portStr = authority.slice(firstColon + 1);
    } else {
      hostRaw = authority;
    }
  }

  if (!hostRaw) throw new Error('地址格式不正确');

  let normalizedHost: string;
  if (bracketed) {
    const inner = hostRaw.slice(1, -1);
    if (!isValidIPv6(inner)) throw new Error('地址格式不正确');
    normalizedHost = `[${inner.toLowerCase()}]`;
  } else {
    normalizedHost = normalizeNonBracketHost(hostRaw);
  }

  let port: number | undefined;
  if (portStr !== undefined) {
    if (!/^\d+$/.test(portStr)) throw new Error('地址格式不正确');
    port = Number(portStr);
    if (!Number.isFinite(port) || port < 1 || port > 65535) {
      throw new Error('端口超出范围');
    }
  }

  const pathPart = pathAndMore.split(/[?#]/)[0];
  const normalizedPath = pathPart.replace(/\/+$/, '');
  if (normalizedPath !== '' && normalizedPath !== '/api') {
    throw new Error('暂不支持带路径前缀的地址');
  }

  const isDefaultPort =
    (scheme === 'http' && port === 80) ||
    (scheme === 'https' && port === 443);
  const portSuffix = port !== undefined && !isDefaultPort ? `:${port}` : '';
  return `${scheme}://${normalizedHost}${portSuffix}`;
}

export async function loadServerConfig(): Promise<void> {
  try {
    const rawAddress = await AsyncStorage.getItem(SERVER_ADDRESS_KEY);
    if (rawAddress) {
      try {
        baseUrl = normalizeBaseUrl(rawAddress);
      } catch {
        baseUrl = null;
      }
    } else {
      baseUrl = null;
    }

    const rawInsecure = await AsyncStorage.getItem(SERVER_INSECURE_KEY);
    serverInsecure = rawInsecure === 'true';
  } catch (err) {
    console.warn('[serverConfig] 读取服务器配置失败', err);
    baseUrl = null;
    serverInsecure = false;
  } finally {
    loaded = true;
  }
}

export function getBaseUrlOrNull(): string | null {
  return baseUrl;
}

export function getBaseUrl(): string {
  if (!baseUrl) throw new Error('SERVER_NOT_CONFIGURED');
  return baseUrl;
}

export function getApiUrl(path: string): string {
  if (typeof path !== 'string' || !path.startsWith('/api/')) {
    throw new Error('bad api path');
  }
  return `${getBaseUrl()}${path}`;
}

export function resolveAssetUrl(u?: string | null): string | null {
  if (typeof u !== 'string') return null;
  const value = u.trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  if (!baseUrl) return null;
  return `${baseUrl}${value.startsWith('/') ? value : `/${value}`}`;
}

export async function saveServerAddress(
  raw: string,
  opts?: { insecure?: boolean }
): Promise<string> {
  const origin = normalizeBaseUrl(raw);
  const insecure = origin.startsWith('http://') && opts?.insecure === true;

  try {
    await AsyncStorage.setItem(SERVER_ADDRESS_KEY, origin);
    await AsyncStorage.setItem(SERVER_INSECURE_KEY, insecure ? 'true' : 'false');
  } catch (err) {
    throw err instanceof Error ? err : new Error('保存服务器地址失败');
  }

  baseUrl = origin;
  serverInsecure = insecure;
  loaded = true;
  // 地址切换后清除缓存的旧公钥，避免用旧服务器公钥加密新服务器密码
  clearPublicKey();
  return origin;
}

export function getServerInsecure(): boolean {
  return serverInsecure;
}

export function isInsecureAllowed(origin: string): boolean {
  if (__DEV__) return true;
  if (typeof origin === 'string' && /^https:\/\//i.test(origin)) return true;
  return getServerInsecure();
}

export async function clearServerAddress(): Promise<void> {
  try {
    await AsyncStorage.multiRemove([SERVER_ADDRESS_KEY, SERVER_INSECURE_KEY]);
  } catch (err) {
    throw err instanceof Error ? err : new Error('清除服务器地址失败');
  } finally {
    baseUrl = null;
    serverInsecure = false;
    loaded = true;
    clearPublicKey();
  }
}

export function isServerConfigured(): boolean {
  return loaded && baseUrl !== null;
}

/**
 * 仅在连接测试等显式场景下，临时把请求基地址指向候选地址，结束后恢复。
 * 不写入持久化存储，避免测试未保存的地址时影响已保存配置。
 */
export async function withTemporaryBaseUrl<T>(
  origin: string,
  task: () => Promise<T>
): Promise<T> {
  const normalized = normalizeBaseUrl(origin);
  const previous = baseUrl;
  baseUrl = normalized;
  try {
    return await task();
  } catch (err) {
    if (err instanceof Error) throw err;
    throw new Error('临时服务器地址请求失败');
  } finally {
    baseUrl = previous;
  }
}
