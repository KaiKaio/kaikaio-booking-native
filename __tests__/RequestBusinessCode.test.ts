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

import request, { ApiBusinessError } from '../request';
import { getBaseUrl, getBaseUrlOrNull, getApiUrl } from '../utils/serverConfig';
import { getAuthToken } from '../utils/authStorage';

const mockGetBaseUrl = getBaseUrl as jest.Mock;
const mockGetBaseUrlOrNull = getBaseUrlOrNull as jest.Mock;
const mockGetApiUrl = getApiUrl as jest.Mock;
const mockGetAuthToken = getAuthToken as jest.Mock;

const originalFetch = global.fetch;

function mockJsonResponse(body: any) {
  (global.fetch as jest.Mock).mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => body,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetBaseUrlOrNull.mockReturnValue('https://api.example.com');
  mockGetBaseUrl.mockReturnValue('https://api.example.com');
  mockGetApiUrl.mockImplementation((p: string) => `${mockGetBaseUrl()}${p}`);
  mockGetAuthToken.mockResolvedValue(null);
  global.fetch = jest.fn();
});

afterEach(() => {
  jest.restoreAllMocks();
  global.fetch = originalFetch;
});

describe('request 业务 code 集中处理', () => {
  it('HTTP 200 且业务 code 为 200 时返回完整 envelope', async () => {
    const envelope = { code: 200, msg: 'ok', data: { x: 1 } };
    mockJsonResponse(envelope);

    await expect(request('/api/test')).resolves.toEqual(envelope);
  });

  it('HTTP 200 但业务 code 非 200 时抛出 ApiBusinessError（带 code 与 msg）', async () => {
    mockJsonResponse({ code: 500, msg: '余额不足', data: null });

    const error = await request('/api/test').catch((e: any) => e);

    expect(error).toBeInstanceOf(ApiBusinessError);
    expect(error.code).toBe(500);
    expect(error.message).toBe('余额不足');
  });

  it('业务失败无 msg 时使用默认文案', async () => {
    mockJsonResponse({ code: 500 });

    const error = await request('/api/test').catch((e: any) => e);

    expect(error).toBeInstanceOf(ApiBusinessError);
    expect(error.code).toBe(500);
    expect(error.message).toBe('请求失败');
  });

  it('响应为 {code:200} 且 data 为 undefined 时原样返回', async () => {
    mockJsonResponse({ code: 200 });

    await expect(request('/api/test')).resolves.toEqual({ code: 200 });
  });

  it('响应体无 code 字段时原样返回（豁免）', async () => {
    mockJsonResponse({ msg: 'x' });

    await expect(request('/api/test')).resolves.toEqual({ msg: 'x' });
  });

  it('raw: true 时跳过业务 code 检查并返回完整 envelope', async () => {
    const envelope = { code: 500, msg: '余额不足', data: null };
    mockJsonResponse(envelope);

    await expect(request('/api/test', { raw: true })).resolves.toEqual(envelope);
  });

  it('业务 code 409 抛出的 ApiBusinessError 携带响应 data.current', async () => {
    mockJsonResponse({
      code: 409,
      msg: '账单已被其他设备修改，请刷新后重试',
      data: { current: { id: 1, version: 2 } },
    });

    const error = await request('/api/test').catch((e: any) => e);

    expect(error).toBeInstanceOf(ApiBusinessError);
    expect(error.code).toBe(409);
    expect(error.message).toBe('账单已被其他设备修改，请刷新后重试');
    expect(error.data.current.version).toBe(2);
  });
});
