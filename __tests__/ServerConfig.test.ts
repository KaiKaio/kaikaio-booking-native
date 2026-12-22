import { normalizeBaseUrl } from '../utils/serverConfig';

describe('normalizeBaseUrl', () => {
  it('裸 IP:Port 默认补 https', () => {
    expect(normalizeBaseUrl('192.168.1.10:7009')).toBe('https://192.168.1.10:7009');
  });

  it('显式 http 保留', () => {
    expect(normalizeBaseUrl('http://192.168.1.10:7009')).toBe('http://192.168.1.10:7009');
  });

  it('去末尾斜杠', () => {
    expect(normalizeBaseUrl('https://kaikaio.example.com/')).toBe('https://kaikaio.example.com');
  });

  it('/api 后缀视为手误去掉', () => {
    expect(normalizeBaseUrl('https://kaikaio.example.com/api')).toBe('https://kaikaio.example.com');
  });

  it('默认端口省略', () => {
    expect(normalizeBaseUrl('https://example.com:443')).toBe('https://example.com');
    expect(normalizeBaseUrl('http://example.com:80')).toBe('http://example.com');
  });

  it('IPv6 必须带方括号', () => {
    expect(normalizeBaseUrl('http://[fe80::1]:7009')).toBe('http://[fe80::1]:7009');
  });

  it('未加方括号的 IPv6 报错', () => {
    expect(() => normalizeBaseUrl('http://fe80::1:7009')).toThrow();
  });

  it('非法 IPv4 报错', () => {
    expect(() => normalizeBaseUrl('http://999.1.1.1:7009')).toThrow();
  });

  it('非法协议报错', () => {
    expect(() => normalizeBaseUrl('ftp://example.com')).toThrow('仅支持 http 或 https');
  });

  it('端口越界报错', () => {
    expect(() => normalizeBaseUrl('http://example.com:70000')).toThrow('端口超出范围');
  });

  it('空地址报错', () => {
    expect(() => normalizeBaseUrl('   ')).toThrow('地址不能为空');
  });

  it('带路径前缀报错', () => {
    expect(() => normalizeBaseUrl('https://example.com/proxy')).toThrow('暂不支持带路径前缀的地址');
  });

  it('含 @ 的地址报错', () => {
    expect(() => normalizeBaseUrl('http://user@example.com')).toThrow();
  });

  it('domain 小写化', () => {
    expect(normalizeBaseUrl('https://Example.COM:8443')).toBe('https://example.com:8443');
  });
});
