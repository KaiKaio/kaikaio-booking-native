jest.mock('../request', () => ({
  __esModule: true,
  default: jest.fn(() => Promise.resolve({ code: 200, data: { sessions: [] } })),
}));

jest.mock('../utils/authStorage', () => ({
  getRefreshToken: jest.fn(),
}));

import request from '../request';
import { getRefreshToken } from '../utils/authStorage';
import {
  UserSession,
  getSessions,
  revokeSession,
  logout,
  logoutAll,
} from '../services/user';
import {
  decodeJwtPayload,
  isCurrentSession,
  findCurrentSessionId,
  formatSessionTime,
} from '../utils/session';

const mockRequest = request as jest.Mock;
const mockGetRefreshToken = getRefreshToken as jest.Mock;

function makeToken(payload: Record<string, unknown>): string {
  const encode = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(payload)}.sig`;
}

function makeSession(overrides: Partial<UserSession> = {}): UserSession {
  return {
    id: 1,
    jti: null,
    device: 'okhttp/4.9',
    ip: '10.0.0.2',
    created_at: '2026-12-26 12:00:00',
    expires_at: '2026-12-26 20:00:00',
    revoked: 0,
    ...overrides,
  };
}

describe('会话管理接口对接（services/user）', () => {
  beforeEach(() => {
    mockRequest.mockClear();
    mockRequest.mockResolvedValue({ code: 200 });
    mockGetRefreshToken.mockReset();
    mockGetRefreshToken.mockResolvedValue('rt-test');
  });

  it('getSessions 调用 GET /api/user/sessions', async () => {
    await getSessions();
    expect(mockRequest).toHaveBeenCalledWith('/api/user/sessions', { method: 'GET' });
  });

  it('revokeSession 以 { id } 调用 POST /api/user/sessions/revoke', async () => {
    await revokeSession(12);
    expect(mockRequest).toHaveBeenCalledWith('/api/user/sessions/revoke', {
      method: 'POST',
      body: JSON.stringify({ id: 12 }),
    });
  });

  it('logout 携带 refreshToken 调用 POST /api/user/logout 并带短线超时', async () => {
    await logout();
    expect(mockRequest).toHaveBeenCalledWith('/api/user/logout', {
      method: 'POST',
      body: JSON.stringify({ refreshToken: 'rt-test' }),
      timeout: 5000,
    });
  });

  it('logout 在无 refreshToken 时不带 body', async () => {
    mockGetRefreshToken.mockResolvedValue(null);
    await logout();
    expect(mockRequest).toHaveBeenCalledWith('/api/user/logout', {
      method: 'POST',
      timeout: 5000,
    });
  });

  it('logoutAll 携带 refreshToken 调用 POST /api/user/logout/all', async () => {
    await logoutAll();
    expect(mockRequest).toHaveBeenCalledWith('/api/user/logout/all', {
      method: 'POST',
      body: JSON.stringify({ refreshToken: 'rt-test' }),
    });
  });

  it('logoutAll 在无 refreshToken 时不带 body', async () => {
    mockGetRefreshToken.mockResolvedValue(null);
    await logoutAll();
    expect(mockRequest).toHaveBeenCalledWith('/api/user/logout/all', { method: 'POST' });
  });
});

describe('会话工具函数（utils/session）', () => {
  it('decodeJwtPayload 解析 base64url payload，非法 token 返回 null', () => {
    const token = makeToken({ userid: '7', iat: 100, exp: 200 });
    expect(decodeJwtPayload(token)).toEqual({ userid: '7', iat: 100, exp: 200 });
    expect(decodeJwtPayload('')).toBeNull();
    expect(decodeJwtPayload('not-a-jwt')).toBeNull();
    expect(decodeJwtPayload('a.!!!.c')).toBeNull();
  });

  it('isCurrentSession 按 token exp 与会话 expires_at 匹配（兼容 UTC+8 / UTC）', () => {
    const exp = Date.UTC(2026, 11, 26, 12, 0, 0) / 1000;
    const payload = { exp };

    // 服务端按 UTC+8 写入本地时间字符串
    expect(isCurrentSession(makeSession({ expires_at: '2026-12-26 20:00:00' }), payload)).toBe(true);
    // 服务端按 UTC 写入时同样匹配
    expect(isCurrentSession(makeSession({ expires_at: '2026-12-26 12:00:00' }), payload)).toBe(true);
    // 其他会话（exp 不同）不匹配
    expect(isCurrentSession(makeSession({ expires_at: '2026-12-26 18:30:00' }), payload)).toBe(false);
    // 无法解析 payload 时不标记当前设备
    expect(isCurrentSession(makeSession(), null)).toBe(false);
  });

  it('isCurrentSession 优先比对 jti（token 与会话均带 jti 时）', () => {
    const payload = { jti: 'jti-abc', exp: Date.UTC(2030, 0, 1) / 1000 };
    expect(
      isCurrentSession(makeSession({ jti: 'jti-abc', expires_at: '2026-01-01 00:00:00' }), payload)
    ).toBe(true);
    expect(
      isCurrentSession(makeSession({ jti: 'jti-other', expires_at: '2026-01-01 00:00:00' }), payload)
    ).toBe(false);
  });

  it('findCurrentSessionId 找到当前会话 id，否则返回 null', () => {
    const exp = Date.UTC(2026, 11, 26, 12, 0, 0) / 1000;
    const sessions = [
      makeSession({ id: 21, expires_at: '2026-12-26 18:30:00' }),
      makeSession({ id: 22, expires_at: '2026-12-26 20:00:00' }),
    ];
    expect(findCurrentSessionId(sessions, { exp })).toBe(22);
    expect(findCurrentSessionId(sessions, null)).toBeNull();
  });

  it('formatSessionTime 精确到分钟，空值回退为「未知」', () => {
    expect(formatSessionTime('2026-12-26 20:00:00')).toBe('2026-12-26 20:00');
    expect(formatSessionTime('')).toBe('未知');
    expect(formatSessionTime(null)).toBe('未知');
  });
});
