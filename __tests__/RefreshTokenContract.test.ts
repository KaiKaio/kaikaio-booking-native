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

jest.mock('../utils/navigationRef', () => ({
  resetToLogin: jest.fn(),
}));

import { refreshAccessToken } from '../request';
import { getBaseUrl, getBaseUrlOrNull, getApiUrl } from '../utils/serverConfig';
import { getRefreshToken, setAuthTokenPair } from '../utils/authStorage';

const mockGetBaseUrl = getBaseUrl as jest.Mock;
const mockGetBaseUrlOrNull = getBaseUrlOrNull as jest.Mock;
const mockGetApiUrl = getApiUrl as jest.Mock;
const mockGetRefreshToken = getRefreshToken as jest.Mock;
const mockSetAuthTokenPair = setAuthTokenPair as jest.Mock;

const originalFetch = global.fetch;

function mockResponse(status: number, body: any, jsonError?: Error) {
  (global.fetch as jest.Mock).mockResolvedValueOnce({
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      if (jsonError) throw jsonError;
      return body;
    },
  });
}

function mockJsonResponse(body: any) {
  mockResponse(200, body);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetBaseUrlOrNull.mockReturnValue('https://api.example.com');
  mockGetBaseUrl.mockReturnValue('https://api.example.com');
  mockGetApiUrl.mockImplementation((p: string) => `${mockGetBaseUrl()}${p}`);
  mockGetRefreshToken.mockResolvedValue('old-r');
  mockSetAuthTokenPair.mockResolvedValue(undefined);
  global.fetch = jest.fn();
});

afterEach(() => {
  jest.restoreAllMocks();
  global.fetch = originalFetch;
});

describe('refreshAccessToken 响应解析契约', () => {
  it('顶层 accessToken + refreshToken => ok，保存两个 token', async () => {
    mockJsonResponse({ accessToken: 'a', refreshToken: 'b' });

    await expect(refreshAccessToken()).resolves.toBe('ok');
    expect(mockSetAuthTokenPair).toHaveBeenCalledWith('a', 'b');
  });

  it('顶层 token + refreshToken => ok，使用 token 作为 accessToken', async () => {
    mockJsonResponse({ token: 't', refreshToken: 'r' });

    await expect(refreshAccessToken()).resolves.toBe('ok');
    expect(mockSetAuthTokenPair).toHaveBeenCalledWith('t', 'r');
  });

  it('嵌套 data.accessToken + data.refreshToken => ok', async () => {
    mockJsonResponse({ data: { accessToken: 't2', refreshToken: 'r2' } });

    await expect(refreshAccessToken()).resolves.toBe('ok');
    expect(mockSetAuthTokenPair).toHaveBeenCalledWith('t2', 'r2');
  });

  it('仅有顶层 accessToken、无 refreshToken 时保留旧 refreshToken', async () => {
    mockJsonResponse({ accessToken: 'new-access' });

    await expect(refreshAccessToken()).resolves.toBe('ok');
    expect(mockSetAuthTokenPair).toHaveBeenCalledWith('new-access', 'old-r');
  });

  it('仅有嵌套 data.data.accessToken、无 refreshToken 时保留旧 refreshToken', async () => {
    mockJsonResponse({ data: { accessToken: 'nested-access' } });

    await expect(refreshAccessToken()).resolves.toBe('ok');
    expect(mockSetAuthTokenPair).toHaveBeenCalledWith('nested-access', 'old-r');
  });

  it('HTTP 401 => auth_failed，且不调用 setAuthTokenPair', async () => {
    mockResponse(401, { msg: 'expired' });

    await expect(refreshAccessToken()).resolves.toBe('auth_failed');
    expect(mockSetAuthTokenPair).not.toHaveBeenCalled();
  });

  it('HTTP 200 但业务 code 为 401 => auth_failed', async () => {
    mockJsonResponse({ code: 401, msg: 'expired' });

    await expect(refreshAccessToken()).resolves.toBe('auth_failed');
    expect(mockSetAuthTokenPair).not.toHaveBeenCalled();
  });

  it('HTTP 200 业务 code 为 403 => auth_failed', async () => {
    mockJsonResponse({ code: 403, msg: 'forbidden' });

    await expect(refreshAccessToken()).resolves.toBe('auth_failed');
    expect(mockSetAuthTokenPair).not.toHaveBeenCalled();
  });

  it('HTTP 200 但没有任何 token 字段 => network_failed，不清除会话', async () => {
    mockJsonResponse({ msg: 'ok' });

    await expect(refreshAccessToken()).resolves.toBe('network_failed');
    expect(mockSetAuthTokenPair).not.toHaveBeenCalled();
  });

  it('HTTP 200 但业务 code 为 500 => network_failed，不调用 setAuthTokenPair', async () => {
    mockJsonResponse({ code: 500, msg: 'err' });

    await expect(refreshAccessToken()).resolves.toBe('network_failed');
    expect(mockSetAuthTokenPair).not.toHaveBeenCalled();
  });

  it('HTTP 400 => network_failed', async () => {
    mockResponse(400, { code: 400, msg: 'missing refreshToken' });

    await expect(refreshAccessToken()).resolves.toBe('network_failed');
    expect(mockSetAuthTokenPair).not.toHaveBeenCalled();
  });

  it('HTTP 502 => network_failed', async () => {
    mockResponse(502, {});

    await expect(refreshAccessToken()).resolves.toBe('network_failed');
    expect(mockSetAuthTokenPair).not.toHaveBeenCalled();
  });

  it('fetch reject => network_failed', async () => {
    (global.fetch as jest.Mock).mockRejectedValueOnce(new Error('network down'));

    await expect(refreshAccessToken()).resolves.toBe('network_failed');
    expect(mockSetAuthTokenPair).not.toHaveBeenCalled();
  });

  it('getRefreshToken 返回 null => auth_failed，且不发起请求', async () => {
    mockGetRefreshToken.mockResolvedValueOnce(null);

    await expect(refreshAccessToken()).resolves.toBe('auth_failed');
    expect(global.fetch).not.toHaveBeenCalled();
    expect(mockSetAuthTokenPair).not.toHaveBeenCalled();
  });

  it('JSON 解析失败 => network_failed', async () => {
    mockResponse(200, null, new Error('invalid json'));

    await expect(refreshAccessToken()).resolves.toBe('network_failed');
    expect(mockSetAuthTokenPair).not.toHaveBeenCalled();
  });

  it('响应为 null / 非对象时不抛错，返回 network_failed', async () => {
    mockJsonResponse(null);
    await expect(refreshAccessToken()).resolves.toBe('network_failed');

    mockJsonResponse('plain string');
    await expect(refreshAccessToken()).resolves.toBe('network_failed');
    expect(mockSetAuthTokenPair).not.toHaveBeenCalled();
  });
});
