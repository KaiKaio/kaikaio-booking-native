jest.mock('../request', () => ({
  __esModule: true,
  default: jest.fn(),
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import request from '../request';
import {
  SyncItem,
  SyncTombstone,
  chunkSyncItems,
  getConfigSyncDirtyKey,
  getConfigSyncDirtyVersionKey,
  getConfigSyncMetaKey,
  getConfigSyncSinceKey,
  getConfigSyncTombstoneKey,
  pushConfigs,
  runPushBatches,
} from '../services/configSync';

const mockRequest = request as jest.Mock;

const makeItems = (count: number): SyncItem[] =>
  Array.from({ length: count }, (_, i) => ({
    type: 'recurring_bill' as const,
    id: `i${i + 1}`,
    payload: { id: `i${i + 1}` },
    deleted: false,
    updatedAt: 1000 + i,
  }));

describe('chunkSyncItems 分批切分', () => {
  it('空数组返回空批次', () => {
    expect(chunkSyncItems([])).toEqual([]);
  });

  it('默认按 80 条切分并保持原顺序', () => {
    const eighty = makeItems(80);
    const batches80 = chunkSyncItems(eighty);
    expect(batches80).toHaveLength(1);
    expect(batches80[0]).toEqual(eighty);

    const eightyOne = makeItems(81);
    expect(chunkSyncItems(eightyOne).map(b => b.length)).toEqual([80, 1]);

    const twoEightyOne = makeItems(281);
    expect(chunkSyncItems(twoEightyOne).map(b => b.length)).toEqual([80, 80, 80, 41]);
  });

  it('支持自定义 size', () => {
    const batches = chunkSyncItems(makeItems(25), 10);
    expect(batches.map(b => b.length)).toEqual([10, 10, 5]);
  });

  it('size 为 0 或 undefined 时回退 80', () => {
    expect(chunkSyncItems(makeItems(100), 0).map(b => b.length)).toEqual([80, 20]);
    expect(chunkSyncItems(makeItems(100), undefined).map(b => b.length)).toEqual([80, 20]);
  });
});

describe('pushConfigs 空数组与非空回归', () => {
  beforeEach(() => {
    mockRequest.mockReset();
  });

  it('空数组不发请求并返回成功空结果', async () => {
    const result = await pushConfigs([]);
    expect(mockRequest).not.toHaveBeenCalled();
    expect(result).not.toBeNull();
    expect(result?.results).toEqual([]);
    expect(result?.cursor).toBeUndefined();
  });

  it('非空 items 发一次请求并透传 results/cursor', async () => {
    const results = [
      { type: 'recurring_bill' as const, id: 'b1', accepted: true, updatedAt: 100 },
    ];
    mockRequest.mockResolvedValueOnce({
      code: 200,
      msg: 'ok',
      data: { serverTime: 1, cursor: 9, results },
    });

    const items: SyncItem[] = [
      { type: 'recurring_bill', id: 'b1', deleted: false, updatedAt: 100 },
    ];
    const data = await pushConfigs(items);

    expect(mockRequest).toHaveBeenCalledTimes(1);
    const [path, options] = mockRequest.mock.calls[0];
    expect(path).toBe('/api/sync/push');
    expect(JSON.parse(options.body).items).toEqual(items);
    expect(data?.results).toEqual(results);
    expect(data?.cursor).toBe(9);
  });
});

describe('runPushBatches 分批推送', () => {
  const account = 'batch-tester';

  beforeEach(async () => {
    await AsyncStorage.clear();
    mockRequest.mockReset();
  });

  it('空 items 零请求且不动 dirty/游标存储', async () => {
    await AsyncStorage.setItem(getConfigSyncDirtyKey(account), 'true');
    await AsyncStorage.setItem(getConfigSyncSinceKey(account), '3');
    const snapshot = { 'recurring_bill:b1': 100 };

    const result = await runPushBatches({
      account,
      items: [],
      meta: snapshot,
      versionBefore: 7,
      cursorBefore: 3,
    });

    expect(mockRequest).not.toHaveBeenCalled();
    expect(result.ok).toBe(true);
    expect(result.results).toEqual([]);
    expect(result.cursor).toBe(3);
    expect(result.needResync).toBe(false);
    expect(result.meta).toEqual(snapshot);
    expect(result.meta).not.toBe(snapshot);
    expect(await AsyncStorage.getItem(getConfigSyncDirtyKey(account))).toBe('true');
    expect(await AsyncStorage.getItem(getConfigSyncSinceKey(account))).toBe('3');
  });

  it('281 条按 4 批全部成功：逐批持久化 meta、清理墓碑、不推进游标并清 dirty', async () => {
    const items: SyncItem[] = [];
    for (let i = 1; i <= 50; i++) {
      items.push({
        type: 'recurring_bill',
        id: `b${i}`,
        payload: { id: `b${i}` },
        deleted: false,
        updatedAt: 1000 + i,
      });
    }
    for (let i = 1; i <= 30; i++) {
      items.push({
        type: 'bill_template',
        id: `t${i}`,
        payload: { id: `t${i}` },
        deleted: false,
        updatedAt: 2000 + i,
      });
    }
    items.push({
      type: 'reminder_settings',
      id: 'default',
      payload: { reminderEnabled: true },
      deleted: false,
      updatedAt: 3000,
    });
    const tombstones: SyncTombstone[] = [];
    for (let i = 1; i <= 200; i++) {
      tombstones.push({ type: 'recurring_bill', id: `x${i}`, updatedAt: 4000 + i });
      items.push({
        type: 'recurring_bill',
        id: `x${i}`,
        deleted: true,
        updatedAt: 4000 + i,
      });
    }
    expect(items).toHaveLength(281);

    await AsyncStorage.setItem(getConfigSyncDirtyKey(account), 'true');
    await AsyncStorage.setItem(
      getConfigSyncTombstoneKey(account),
      JSON.stringify(tombstones)
    );
    await AsyncStorage.setItem(getConfigSyncDirtyVersionKey(account), '7');
    await AsyncStorage.setItem(getConfigSyncSinceKey(account), '10');

    let callIndex = 0;
    mockRequest.mockImplementation(async (_path: string, options: { body: string }) => {
      callIndex += 1;
      const parsed = JSON.parse(options.body);
      return {
        code: 200,
        msg: 'ok',
        data: {
          serverTime: 1,
          cursor: callIndex * 10,
          results: parsed.items.map(
            (it: { type: string; id: string; updatedAt: number }) => ({
              type: it.type,
              id: it.id,
              accepted: true,
              updatedAt: it.updatedAt,
              rev: 0,
            })
          ),
        },
      };
    });

    const result = await runPushBatches({
      account,
      items,
      meta: {},
      versionBefore: 7,
      cursorBefore: 10,
    });

    expect(mockRequest).toHaveBeenCalledTimes(4);
    const batches = mockRequest.mock.calls.map(call => JSON.parse(call[1].body).items);
    for (const batch of batches) {
      expect(batch.length).toBeLessThanOrEqual(80);
    }
    expect(batches.flat()).toEqual(items);

    const storedMeta = JSON.parse(
      (await AsyncStorage.getItem(getConfigSyncMetaKey(account))) || '{}'
    );
    expect(storedMeta['recurring_bill:b1']).toBe(1001);
    expect(storedMeta['bill_template:t1']).toBe(2001);
    expect(storedMeta['reminder_settings:default']).toBe(3000);
    expect(storedMeta['recurring_bill:x200']).toBe(4200);
    expect(Object.keys(storedMeta)).toHaveLength(281);

    expect(
      JSON.parse((await AsyncStorage.getItem(getConfigSyncTombstoneKey(account))) || '[]')
    ).toEqual([]);
    expect(await AsyncStorage.getItem(getConfigSyncDirtyKey(account))).toBe('false');
    expect(await AsyncStorage.getItem(getConfigSyncSinceKey(account))).toBe('10');

    expect(result.ok).toBe(true);
    expect(result.needResync).toBe(false);
    expect(result.cursor).toBe(10);
    expect(result.results).toHaveLength(281);
    expect(result.meta).toEqual(storedMeta);
  });

  it('第 2 批失败：保留 dirty、只清理第 1 批墓碑、meta 与 results 仅含第 1 批', async () => {
    const items: SyncItem[] = [];
    const tombstones: SyncTombstone[] = [];
    for (let i = 1; i <= 70; i++) {
      items.push({
        type: 'recurring_bill',
        id: `b${i}`,
        payload: { id: `b${i}` },
        deleted: false,
        updatedAt: 1000 + i,
      });
    }
    for (let i = 1; i <= 10; i++) {
      items.push({
        type: 'recurring_bill',
        id: `x${i}`,
        deleted: true,
        updatedAt: 2000 + i,
      });
      tombstones.push({ type: 'recurring_bill', id: `x${i}`, updatedAt: 2000 + i });
    }
    for (let i = 1; i <= 20; i++) {
      items.push({
        type: 'recurring_bill',
        id: `y${i}`,
        deleted: true,
        updatedAt: 3000 + i,
      });
      tombstones.push({ type: 'recurring_bill', id: `y${i}`, updatedAt: 3000 + i });
    }
    expect(items).toHaveLength(100);

    await AsyncStorage.setItem(getConfigSyncDirtyKey(account), 'true');
    await AsyncStorage.setItem(
      getConfigSyncTombstoneKey(account),
      JSON.stringify(tombstones)
    );
    await AsyncStorage.setItem(getConfigSyncDirtyVersionKey(account), '7');

    mockRequest.mockImplementationOnce(
      async (_path: string, options: { body: string }) => {
        const parsed = JSON.parse(options.body);
        return {
          code: 200,
          msg: 'ok',
          data: {
            serverTime: 1,
            cursor: 15,
            results: parsed.items.map(
              (it: { type: string; id: string; updatedAt: number }) => ({
                type: it.type,
                id: it.id,
                accepted: true,
                updatedAt: it.updatedAt,
              })
            ),
          },
        };
      }
    );
    mockRequest.mockResolvedValueOnce({ code: 400, msg: '参数错误', data: null });

    const result = await runPushBatches({
      account,
      items,
      meta: {},
      versionBefore: 7,
      cursorBefore: 0,
    });

    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(result.ok).toBe(false);
    expect(result.needResync).toBe(false);
    expect(await AsyncStorage.getItem(getConfigSyncDirtyKey(account))).toBe('true');

    const storedTombstones: SyncTombstone[] = JSON.parse(
      (await AsyncStorage.getItem(getConfigSyncTombstoneKey(account))) || '[]'
    );
    expect(storedTombstones).toHaveLength(20);
    expect(storedTombstones.every(t => t.id.startsWith('y'))).toBe(true);

    const storedMeta = JSON.parse(
      (await AsyncStorage.getItem(getConfigSyncMetaKey(account))) || '{}'
    );
    expect(Object.keys(storedMeta)).toHaveLength(80);
    expect(storedMeta['recurring_bill:b1']).toBe(1001);
    expect(storedMeta['recurring_bill:x1']).toBe(2001);
    expect(Object.keys(storedMeta).some(k => k.includes(':y'))).toBe(false);

    expect(result.results).toHaveLength(80);
    expect(result.cursor).toBe(0);
  });

  it('push 中途版本变化：停止剩余批次并置 needResync', async () => {
    const items = makeItems(90);

    await AsyncStorage.setItem(getConfigSyncDirtyKey(account), 'true');
    await AsyncStorage.setItem(getConfigSyncDirtyVersionKey(account), '7');
    await AsyncStorage.setItem(getConfigSyncSinceKey(account), '10');

    mockRequest.mockImplementation(
      async (_path: string, options: { body: string }) => {
        await AsyncStorage.setItem(getConfigSyncDirtyVersionKey(account), '8');
        const parsed = JSON.parse(options.body);
        return {
          code: 200,
          msg: 'ok',
          data: {
            serverTime: 1,
            cursor: 55,
            results: parsed.items.map(
              (it: { type: string; id: string; updatedAt: number }) => ({
                type: it.type,
                id: it.id,
                accepted: true,
                updatedAt: it.updatedAt,
              })
            ),
          },
        };
      }
    );

    const result = await runPushBatches({
      account,
      items,
      meta: {},
      versionBefore: 7,
      cursorBefore: 10,
    });

    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    expect(result.needResync).toBe(true);
    expect(result.results).toHaveLength(80);
    expect(result.cursor).toBe(10);
    expect(await AsyncStorage.getItem(getConfigSyncDirtyKey(account))).toBe('true');
    expect(await AsyncStorage.getItem(getConfigSyncSinceKey(account))).toBe('10');
  });

  it('LWW 被拒条目不进入 meta，但保留在返回 results 中', async () => {
    const items: SyncItem[] = [
      { type: 'recurring_bill', id: 'b1', deleted: false, updatedAt: 100 },
      { type: 'recurring_bill', id: 'b2', deleted: false, updatedAt: 200 },
      { type: 'recurring_bill', id: 'b3', deleted: false, updatedAt: 300 },
    ];

    await AsyncStorage.setItem(getConfigSyncDirtyKey(account), 'true');
    await AsyncStorage.setItem(getConfigSyncDirtyVersionKey(account), '7');

    const serverResults = [
      { type: 'recurring_bill' as const, id: 'b1', accepted: true, updatedAt: 100 },
      { type: 'recurring_bill' as const, id: 'b2', accepted: false, updatedAt: 900 },
      { type: 'recurring_bill' as const, id: 'b3', accepted: true, updatedAt: 300 },
    ];
    mockRequest.mockResolvedValueOnce({
      code: 200,
      msg: 'ok',
      data: { serverTime: 1, cursor: 5, results: serverResults },
    });

    const result = await runPushBatches({
      account,
      items,
      meta: {},
      versionBefore: 7,
      cursorBefore: 0,
    });

    expect(result.ok).toBe(true);
    expect(result.results).toHaveLength(3);
    expect(result.results[1]).toEqual(serverResults[1]);
    expect(result.meta['recurring_bill:b1']).toBe(100);
    expect(result.meta['recurring_bill:b2']).toBeUndefined();
    expect(result.meta['recurring_bill:b3']).toBe(300);
  });
});
