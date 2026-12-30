jest.mock('../request', () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock('../utils/authStorage', () => ({
  getAuthToken: jest.fn(async () => 'test-token'),
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import request from '../request';
import {
  SyncItem,
  getConfigSyncDirtyKey,
  getConfigSyncDirtyVersionKey,
  getConfigSyncMetaKey,
  getConfigSyncSinceKey,
  runPushBatches,
} from '../services/configSync';
import {
  RecurringBill,
  getRecurringBillsKey,
} from '../services/recurringBills';
import { ACTIVE_ACCOUNT_STORAGE_KEY } from '../utils/storage';
import { runSyncOnce } from '../hooks/useConfigSync';

const mockRequest = request as jest.Mock;

const makeItems = (count: number): SyncItem[] =>
  Array.from({ length: count }, (_, i) => ({
    type: 'recurring_bill' as const,
    id: `i${i + 1}`,
    payload: { id: `i${i + 1}` },
    deleted: false,
    updatedAt: 1000 + i,
  }));

const makeBill = (id: string, name: string, createdAt: number): RecurringBill => ({
  id,
  name,
  amount: 100,
  categoryId: 1,
  categoryName: '餐饮',
  type: '1',
  cycle: 'monthly',
  startDate: '2026-01-01',
  mode: 'confirm',
  paused: false,
  nextDueDate: '2026-02-01',
  createdAt,
  bookId: 0,
});

describe('push 不推进 pull 游标（issue #60）', () => {
  const account = 'push-cursor-tester';

  beforeEach(async () => {
    await AsyncStorage.clear();
    mockRequest.mockReset();
    await AsyncStorage.setItem(ACTIVE_ACCOUNT_STORAGE_KEY, account);
  });

  it('runPushBatches 全部成功：存储游标与返回 cursor 均保持 cursorBefore，不采纳 push 响应 cursor', async () => {
    await AsyncStorage.setItem(getConfigSyncSinceKey(account), '10');
    await AsyncStorage.setItem(getConfigSyncDirtyKey(account), 'true');
    await AsyncStorage.setItem(getConfigSyncDirtyVersionKey(account), '7');

    mockRequest.mockResolvedValueOnce({
      code: 200,
      msg: 'ok',
      data: {
        serverTime: 1,
        cursor: 12,
        results: [
          { type: 'recurring_bill', id: 'i1', accepted: true, updatedAt: 1000 },
        ],
      },
    });

    const result = await runPushBatches({
      account,
      items: [makeItems(1)[0]],
      meta: {},
      versionBefore: 7,
      cursorBefore: 10,
    });

    expect(result.ok).toBe(true);
    expect(result.needResync).toBe(false);
    expect(result.cursor).toBe(10);
    expect(await AsyncStorage.getItem(getConfigSyncSinceKey(account))).toBe('10');
    expect(await AsyncStorage.getItem(getConfigSyncDirtyKey(account))).toBe('false');
  });

  it('runPushBatches needResync 路径（push 期间版本变化）：同样不推进存储游标', async () => {
    await AsyncStorage.setItem(getConfigSyncSinceKey(account), '10');
    await AsyncStorage.setItem(getConfigSyncDirtyKey(account), 'true');
    await AsyncStorage.setItem(getConfigSyncDirtyVersionKey(account), '7');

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
      items: makeItems(90),
      meta: {},
      versionBefore: 7,
      cursorBefore: 10,
    });

    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    expect(result.needResync).toBe(true);
    expect(result.cursor).toBe(10);
    expect(await AsyncStorage.getItem(getConfigSyncSinceKey(account))).toBe('10');
    expect(await AsyncStorage.getItem(getConfigSyncDirtyKey(account))).toBe('true');
  });

  it('runSyncOnce 纯 accepted：push 后仍从 sinceBeforePull 重拉一次', async () => {
    await AsyncStorage.setItem(getConfigSyncSinceKey(account), '10');
    await AsyncStorage.setItem(getConfigSyncDirtyKey(account), 'true');
    await AsyncStorage.setItem(getConfigSyncDirtyVersionKey(account), '5');

    const pullBodies: Array<Record<string, unknown>> = [];
    mockRequest.mockImplementation(
      async (path: string, options: { body: string }) => {
        if (path === '/api/sync/pull') {
          pullBodies.push(JSON.parse(options.body));
          return {
            code: 200,
            msg: 'ok',
            data: { serverTime: 1, cursor: 10, items: [] },
          };
        }
        const parsed = JSON.parse(options.body);
        return {
          code: 200,
          msg: 'ok',
          data: {
            serverTime: 1,
            cursor: 20,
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

    const result = await runSyncOnce();

    expect(result.ok).toBe(true);
    expect(pullBodies).toHaveLength(2);
    expect(pullBodies).toEqual([{ since: 10 }, { since: 10 }]);
    expect(mockRequest).toHaveBeenCalledTimes(3);
    expect(await AsyncStorage.getItem(getConfigSyncSinceKey(account))).toBe('10');
  });

  it('runSyncOnce 首次同步（游标为 0）：push 前后重拉均不传 since', async () => {
    await AsyncStorage.setItem(getConfigSyncSinceKey(account), '0');
    await AsyncStorage.setItem(getConfigSyncDirtyKey(account), 'true');
    await AsyncStorage.setItem(getConfigSyncDirtyVersionKey(account), '1');

    const pullBodies: Array<Record<string, unknown>> = [];
    mockRequest.mockImplementation(
      async (path: string, options: { body: string }) => {
        if (path === '/api/sync/pull') {
          pullBodies.push(JSON.parse(options.body));
          return {
            code: 200,
            msg: 'ok',
            data: { serverTime: 1, cursor: 8, items: [] },
          };
        }
        const parsed = JSON.parse(options.body);
        return {
          code: 200,
          msg: 'ok',
          data: {
            serverTime: 1,
            cursor: 9,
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

    await runSyncOnce();

    expect(pullBodies).toEqual([{}, {}]);
  });

  it('runSyncOnce 被拒场景：仍从 push 前游标重拉并让远端版本收敛', async () => {
    const localBill = makeBill('b1', '本地版本', 100);
    await AsyncStorage.setItem(
      getRecurringBillsKey(account),
      JSON.stringify([localBill])
    );
    await AsyncStorage.setItem(getConfigSyncSinceKey(account), '10');
    await AsyncStorage.setItem(getConfigSyncDirtyKey(account), 'true');
    await AsyncStorage.setItem(getConfigSyncDirtyVersionKey(account), '5');

    const remoteBill = { ...makeBill('b1', '远端版本', 100), amount: 888 };
    const pullBodies: Array<Record<string, unknown>> = [];
    mockRequest.mockImplementation(
      async (path: string, options: { body: string }) => {
        if (path === '/api/sync/pull') {
          pullBodies.push(JSON.parse(options.body));
          if (pullBodies.length === 1) {
            return {
              code: 200,
              msg: 'ok',
              data: { serverTime: 1, cursor: 10, items: [] },
            };
          }
          return {
            code: 200,
            msg: 'ok',
            data: {
              serverTime: 1,
              cursor: 15,
              items: [
                {
                  type: 'recurring_bill',
                  id: 'b1',
                  payload: remoteBill,
                  deleted: false,
                  updatedAt: 900,
                },
              ],
            },
          };
        }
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
                accepted: it.id !== 'b1',
                updatedAt: it.id === 'b1' ? 900 : it.updatedAt,
              })
            ),
          },
        };
      }
    );

    const result = await runSyncOnce();

    expect(result.ok).toBe(true);
    expect(pullBodies).toEqual([{ since: 10 }, { since: 10 }]);
    const savedBills: RecurringBill[] = JSON.parse(
      (await AsyncStorage.getItem(getRecurringBillsKey(account))) || '[]'
    );
    expect(savedBills.find(b => b.id === 'b1')?.name).toBe('远端版本');
    expect(await AsyncStorage.getItem(getConfigSyncSinceKey(account))).toBe('15');
  });

  it('runSyncOnce pull 阶段游标推进不变：pull 返回更大 cursor 时存储游标前进', async () => {
    await AsyncStorage.setItem(getConfigSyncSinceKey(account), '10');
    await AsyncStorage.setItem(getConfigSyncDirtyKey(account), 'false');

    mockRequest.mockResolvedValueOnce({
      code: 200,
      msg: 'ok',
      data: { serverTime: 1, cursor: 42, items: [] },
    });

    const result = await runSyncOnce();

    expect(result).toEqual({ ok: true, needResync: false });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mockRequest.mock.calls[0][1].body)).toEqual({ since: 10 });
    expect(await AsyncStorage.getItem(getConfigSyncSinceKey(account))).toBe('42');
  });

  it('并发竞态回归：设备游标 10、push cursor 12（含被拒项），重拉 since=10 合并 rev=11 条目并推进到 12', async () => {
    const localBill = makeBill('b-own', '本机账单', 500);
    await AsyncStorage.setItem(
      getRecurringBillsKey(account),
      JSON.stringify([localBill])
    );
    await AsyncStorage.setItem(getConfigSyncSinceKey(account), '10');
    await AsyncStorage.setItem(getConfigSyncDirtyKey(account), 'true');
    await AsyncStorage.setItem(getConfigSyncDirtyVersionKey(account), '3');

    // 其他设备在设备游标 10 之后写入的 rev=11 远端条目
    const remotePayload = makeBill('b-rev11', '设备B并发写入', 800);
    const remoteItem: SyncItem = {
      type: 'recurring_bill',
      id: 'b-rev11',
      payload: remotePayload,
      deleted: false,
      updatedAt: 800,
    };

    const pullBodies: Array<Record<string, unknown>> = [];
    mockRequest.mockImplementation(
      async (path: string, options: { body: string }) => {
        if (path === '/api/sync/pull') {
          pullBodies.push(JSON.parse(options.body));
          if (pullBodies.length === 1) {
            return {
              code: 200,
              msg: 'ok',
              data: { serverTime: 1, cursor: 10, items: [] },
            };
          }
          return {
            code: 200,
            msg: 'ok',
            data: { serverTime: 1, cursor: 12, items: [remoteItem] },
          };
        }
        // push 响应 cursor=12 包含被拒项 rev=12，但绝不能直接当 pull 游标用
        return {
          code: 200,
          msg: 'ok',
          data: {
            serverTime: 1,
            cursor: 12,
            results: [
              {
                type: 'recurring_bill',
                id: 'b-own',
                accepted: true,
                updatedAt: 500,
              },
              {
                type: 'recurring_bill',
                id: 'b-rejected',
                accepted: false,
                updatedAt: 950,
              },
            ],
          },
        };
      }
    );

    const result = await runSyncOnce();

    expect(result.ok).toBe(true);
    expect(pullBodies).toEqual([{ since: 10 }, { since: 10 }]);

    const savedBills: RecurringBill[] = JSON.parse(
      (await AsyncStorage.getItem(getRecurringBillsKey(account))) || '[]'
    );
    expect(savedBills.some(b => b.id === 'b-rev11')).toBe(true);
    expect(savedBills.find(b => b.id === 'b-rev11')?.name).toBe('设备B并发写入');
    expect(await AsyncStorage.getItem(getConfigSyncSinceKey(account))).toBe('12');

    const storedMeta = JSON.parse(
      (await AsyncStorage.getItem(getConfigSyncMetaKey(account))) || '{}'
    );
    expect(storedMeta['recurring_bill:b-rev11']).toBe(800);
  });

  it('push 后重拉失败（返回 null）：不更新游标、不报错，ok 仍按 pull 阶段结果判定', async () => {
    await AsyncStorage.setItem(getConfigSyncSinceKey(account), '10');
    await AsyncStorage.setItem(getConfigSyncDirtyKey(account), 'true');
    await AsyncStorage.setItem(getConfigSyncDirtyVersionKey(account), '2');

    let pullCount = 0;
    mockRequest.mockImplementation(
      async (path: string, options: { body: string }) => {
        if (path === '/api/sync/pull') {
          pullCount += 1;
          if (pullCount === 1) {
            expect(JSON.parse(options.body)).toEqual({ since: 10 });
            return {
              code: 200,
              msg: 'ok',
              data: { serverTime: 1, cursor: 11, items: [] },
            };
          }
          return { code: 500, msg: 'server error', data: null };
        }
        const parsed = JSON.parse(options.body);
        return {
          code: 200,
          msg: 'ok',
          data: {
            serverTime: 1,
            cursor: 20,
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

    const result = await runSyncOnce();

    expect(pullCount).toBe(2);
    expect(result).toEqual({ ok: true, needResync: false });
    // 保持 pull 阶段推进到的游标 11，不回退也不被 push cursor=20 覆盖
    expect(await AsyncStorage.getItem(getConfigSyncSinceKey(account))).toBe('11');
  });
});
