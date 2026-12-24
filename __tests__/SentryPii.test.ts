import {
  hashUserIdentifier,
  redactBreadcrumb,
  redactEvent,
} from '../utils/sentryRedaction';

describe('hashUserIdentifier', () => {
  it('同一输入输出稳定，且为 8 位 hex 字符串', () => {
    const first = hashUserIdentifier('12345');
    expect(first).toBe(hashUserIdentifier('12345'));
    expect(first).toMatch(/^[0-9a-f]{8}$/);
  });

  it('不同输入输出不同', () => {
    expect(hashUserIdentifier('alice')).not.toBe(hashUserIdentifier('bob'));
  });
});

describe('redactEvent', () => {
  it('清除 username/email 与 request，已有哈希 id 不二次哈希', () => {
    const event = {
      user: { id: 'deadbeef', username: 'alice', email: 'alice@example.com' },
      request: { headers: { authorization: 'Bearer secret' } },
    };
    const result = redactEvent(event);
    expect(result.user?.username).toBeUndefined();
    expect(result.user?.email).toBeUndefined();
    expect(result.user?.id).toBe('deadbeef');
    expect(result.request).toBeUndefined();
  });

  it('疑似原始数字 id 被哈希', () => {
    const result = redactEvent({ user: { id: '12345' } });
    expect(result.user?.id).toBe(hashUserIdentifier('12345'));
  });
});

describe('redactBreadcrumb', () => {
  it('删除 data 中敏感键并保留其他字段', () => {
    const breadcrumb = {
      category: 'http',
      data: {
        token: 'x',
        Authorization: 'Bearer y',
        cookie: 'z',
        password: 'p',
        url: '/api/bills',
      },
    };
    const result = redactBreadcrumb(breadcrumb);
    expect(result.data).toEqual({ url: '/api/bills' });
    expect(result.category).toBe('http');
  });

  it('无 data 时原样返回', () => {
    const breadcrumb = { message: 'hello', data: undefined };
    expect(redactBreadcrumb(breadcrumb)).toEqual({ message: 'hello', data: undefined });
  });
});
