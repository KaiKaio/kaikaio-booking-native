jest.mock('../utils/serverConfig', () => ({
  getBaseUrl: jest.fn(),
  getBaseUrlOrNull: jest.fn(),
  getApiUrl: jest.fn(),
}));

jest.mock('../utils/authStorage', () => ({
  getAuthToken: jest.fn(),
  getRefreshToken: jest.fn(),
  setAuthTokenPair: jest.fn(),
  clearAuthToken: jest.fn(),
  clearStoredAccount: jest.fn(),
}));

import { resolveRequestUrl } from '../request';
import { getBaseUrl, getApiUrl } from '../utils/serverConfig';
import { getAuthToken } from '../utils/authStorage';

const mockGetBaseUrl = getBaseUrl as jest.Mock;
const mockGetApiUrl = getApiUrl as jest.Mock;
const mockGetAuthToken = getAuthToken as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  mockGetBaseUrl.mockReturnValue('https://api.example.com');
  mockGetApiUrl.mockImplementation((p: string) => {
    if (typeof p !== 'string' || !p.startsWith('/api/')) {
      throw new Error('bad api path');
    }
    return `${mockGetBaseUrl()}${p}`;
  });
});

describe('resolveRequestUrl', () => {
  it('相对路径拼接 baseUrl', () => {
    expect(resolveRequestUrl('/api/x')).toBe('https://api.example.com/api/x');
    expect(mockGetApiUrl).toHaveBeenCalledWith('/api/x');
  });

  it('同源绝对 URL 原样返回', () => {
    expect(resolveRequestUrl('https://api.example.com/api/x')).toBe(
      'https://api.example.com/api/x'
    );
  });

  it('跨源绝对 URL 抛出同源校验错误', () => {
    expect(() => resolveRequestUrl('http://evil.com/api/x')).toThrow(
      '请求地址与当前服务器不一致'
    );
    expect(() => resolveRequestUrl('https://evil.com/api/x')).toThrow(
      '请求地址与当前服务器不一致'
    );
  });

  it('默认端口等价：URL 带默认端口与省略端口的 baseUrl 视为同源（extractOrigin 剥离默认端口）', () => {
    // extractOrigin('http://x.com:80/...') => 'http://x.com'，与 baseUrl 'http://x.com' 相等 → 同源
    mockGetBaseUrl.mockReturnValue('http://x.com');
    expect(resolveRequestUrl('http://x.com:80/api/x')).toBe('http://x.com:80/api/x');

    // 反向：baseUrl 带默认端口、URL 省略时，extractOrigin 剥端口后不相等 → 抛错（预存在行为）
    mockGetBaseUrl.mockReturnValue('http://x.com:80');
    expect(() => resolveRequestUrl('http://x.com/api/x')).toThrow(
      '请求地址与当前服务器不一致'
    );

    // https 默认端口同理
    mockGetBaseUrl.mockReturnValue('https://x.com');
    expect(resolveRequestUrl('https://x.com:443/api/x')).toBe('https://x.com:443/api/x');

    // 双方都不带默认端口时正常同源
    mockGetBaseUrl.mockReturnValue('http://x.com');
    expect(resolveRequestUrl('http://x.com/api/x')).toBe('http://x.com/api/x');
  });

  it('无 scheme 的非法 URL 抛错', () => {
    expect(() => resolveRequestUrl('evil.com/api/x')).toThrow();
    expect(() => resolveRequestUrl('ftp://api.example.com/api/x')).toThrow();
  });

  it('解析地址阶段不读取/组装 Authorization', () => {
    resolveRequestUrl('/api/x');
    expect(mockGetAuthToken).not.toHaveBeenCalled();
  });
});
