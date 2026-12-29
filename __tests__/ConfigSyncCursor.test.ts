jest.mock('../request', () => ({
  __esModule: true,
  default: jest.fn(),
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import request from '../request';
import {
  SyncItem,
  advanceSyncCursor,
  getConfigSyncSinceKey,
  loadSyncSince,
  pullConfigs,
  pushConfigs,
  sanitizeSyncSince,
} from '../services/configSync';

const mockRequest = request as jest.Mock;

describe('sanitizeSyncSince', () => {
  it('保留 0 与合法的小自增 rev', () => {
    expect(sanitizeSyncSince(0)).toBe(0);
    expect(sanitizeSyncSince(1)).toBe(1);
    expect(sanitizeSyncSince(42)).toBe(42);
    expect(sanitizeSyncSince(999999)).toBe(999999);
  });

  it('将污染游标的毫秒时间戳归零', () => {
    expect(sanitizeSyncSince(1700000000000)).toBe(0);
    expect(sanitizeSyncSince(1e12)).toBe(0);
    expect(sanitizeSyncSince(1e11)).toBe(0);
  });

  it('将负数与 NaN 等非法值归零', () => {
    expect(sanitizeSyncSince(-5)).toBe(0);
    expect(sanitizeSyncSince(NaN)).toBe(0);
  });
});

describe('advanceSyncCursor', () => {
  it('candidate 更大时前进', () => {
    expect(advanceSyncCursor(5, 9)).toBe(9);
  });

  it('candidate 更小时保持 current（单调不回退）', () => {
    expect(advanceSyncCursor(9, 5)).toBe(9);
  });

  it('candidate 为 undefined / 0 / NaN 时保持 current', () => {
    expect(advanceSyncCursor(7, undefined)).toBe(7);
    expect(advanceSyncCursor(7, 0)).toBe(7);
    expect(advanceSyncCursor(7, NaN)).toBe(7);
  });

  it('current 为 0 且 candidate 有值时取 candidate', () => {
    expect(advanceSyncCursor(0, 3)).toBe(3);
  });
});

describe('loadSyncSince 自愈', () => {
  const account = 'cursor-tester';

  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('读到污染的毫秒时间戳时返回 0，正常 rev 原样返回', async () => {
    await AsyncStorage.setItem(getConfigSyncSinceKey(account), '1700000000000');
    expect(await loadSyncSince(account)).toBe(0);

    await AsyncStorage.setItem(getConfigSyncSinceKey(account), '42');
    expect(await loadSyncSince(account)).toBe(42);
  });
});

describe('配置同步响应 cursor 契约', () => {
  beforeEach(() => {
    mockRequest.mockReset();
  });

  it('pullConfigs 透传 cursor 且请求体携带 since', async () => {
    mockRequest.mockResolvedValueOnce({
      code: 200,
      msg: 'ok',
      data: { serverTime: 1700000000000, cursor: 42, items: [] },
    });

    const data = await pullConfigs(1);
    expect(data?.cursor).toBe(42);
    expect(mockRequest).toHaveBeenCalledTimes(1);
    const [path, options] = mockRequest.mock.calls[0];
    expect(path).toBe('/api/sync/pull');
    expect(JSON.parse(options.body)).toEqual({ since: 1 });
  });

  it('pushConfigs 透传 cursor', async () => {
    mockRequest.mockResolvedValueOnce({
      code: 200,
      msg: 'ok',
      data: { serverTime: 1700000000000, cursor: 43, results: [] },
    });

    const items: SyncItem[] = [
      { type: 'reminder_settings', id: 'default', deleted: false, updatedAt: 100 },
    ];
    const data = await pushConfigs(items);
    expect(data?.cursor).toBe(43);
  });

  it('旧服务器无 cursor 字段时正常返回（cursor 为 undefined）', async () => {
    mockRequest.mockResolvedValueOnce({
      code: 200,
      msg: 'ok',
      data: { serverTime: 1700000000000, items: [] },
    });
    const pulled = await pullConfigs();
    expect(pulled).not.toBeNull();
    expect(pulled?.cursor).toBeUndefined();

    mockRequest.mockResolvedValueOnce({
      code: 200,
      msg: 'ok',
      data: { serverTime: 1700000000000, results: [] },
    });
    const items: SyncItem[] = [
      { type: 'reminder_settings', id: 'default', deleted: false, updatedAt: 100 },
    ];
    const pushed = await pushConfigs(items);
    expect(pushed).not.toBeNull();
    expect(pushed?.cursor).toBeUndefined();
  });
});
