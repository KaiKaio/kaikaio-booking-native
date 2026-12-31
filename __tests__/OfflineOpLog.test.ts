import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  applyDeleteFilter,
  cancelAndCleanupCancelledAddTombstones,
  cancelLocalAdd,
  enqueueDeleteOp,
  enqueueUpdateOp,
  getPendingDeletes,
  getPendingOps,
  getPendingUpdates,
  isCancelled,
  isCancelledAddTombstone,
  isDeleteIdempotentSuccess,
  legacyBillToAddOp,
  loadOfflineOps,
  markOfflineOpConflict,
  mergeOpForEntity,
  resolveOfflineOpConflict,
  saveOfflineOps,
  syncOfflineOps,
  updatePendingOpPayload,
} from '../utils/offlineOpLog';
import type { OfflineOp } from '../utils/offlineOpLog';
import { ApiBusinessError } from '../request';
import { enqueuePendingBill, enqueueQueued } from '../utils/pendingBillQueue';
import type { SubItem } from '../components/BillGroupItem';
import { getUserPendingBills, saveUserPendingBills } from '../utils/storage';

const makeUpdateOp = (overrides: Partial<OfflineOp> = {}): OfflineOp => ({
  op: 'update',
  clientOpId: 'op_base',
  entityId: '100',
  baseVersion: 0,
  payload: { amount: 10, billId: 100 },
  status: 'pending',
  createdAt: 1000,
  ...overrides,
});

describe('OfflineOpLog: mergeOpForEntity', () => {
  it('同实体 update 合并 payload，保留原 clientOpId 与 createdAt', () => {
    const existing = makeUpdateOp({
      clientOpId: 'op_a',
      createdAt: 100,
      payload: { amount: 10, remark: '旧备注', billId: 5 },
    });
    const incoming = makeUpdateOp({
      clientOpId: 'op_b',
      createdAt: 200,
      payload: { amount: 20, billId: 5 },
    });

    const merged = mergeOpForEntity(existing, incoming);
    expect(merged.payload).toEqual({
      amount: 20,
      remark: '旧备注',
      billId: 5,
    });
    expect(merged.clientOpId).toBe('op_a');
    expect(merged.createdAt).toBe(100);
    expect(merged.op).toBe('update');
  });

  it('delete 覆盖同实体未执行 update，只保留 delete', () => {
    const existing = makeUpdateOp({ clientOpId: 'op_a', createdAt: 100 });
    const incoming: OfflineOp = {
      op: 'delete',
      clientOpId: 'op_del',
      entityId: '100',
      baseVersion: 0,
      payload: { billId: 100 },
      status: 'pending',
      createdAt: 300,
    };

    const merged = mergeOpForEntity(existing, incoming);
    expect(merged.op).toBe('delete');
    expect(merged.clientOpId).toBe('op_del');
    expect(merged.payload).toEqual({ billId: 100 });
  });
});

describe('OfflineOpLog: applyDeleteFilter', () => {
  it('按 pendingDeletes 中的 server id 过滤账单', () => {
    const items = [{ id: 1 }, { id: 2 }, { id: 3 }];
    expect(applyDeleteFilter(items, new Set([2]))).toEqual([{ id: 1 }, { id: 3 }]);
    expect(applyDeleteFilter(items, new Set())).toEqual(items);
  });
});

describe('OfflineOpLog: isDeleteIdempotentSuccess', () => {
  it('code===200 视为成功', () => {
    expect(isDeleteIdempotentSuccess({ code: 200, msg: 'ok' })).toBe(true);
  });

  it('code!==200 但 msg 表示不存在/未找到/404 时视为幂等成功', () => {
    expect(isDeleteIdempotentSuccess({ code: 500, msg: '账单不存在' })).toBe(true);
    expect(isDeleteIdempotentSuccess({ code: 500, msg: '未找到该账单' })).toBe(true);
    expect(isDeleteIdempotentSuccess({ code: 404, msg: '404 not found' })).toBe(true);
  });

  it('其它失败与空响应不算成功', () => {
    expect(isDeleteIdempotentSuccess({ code: 500, msg: '服务器错误' })).toBe(false);
    expect(isDeleteIdempotentSuccess(undefined)).toBe(false);
  });

  it('code===404 视为幂等成功（raw 模式返回对象）', () => {
    expect(isDeleteIdempotentSuccess({ code: 404, msg: '记录不存在或无权删除' })).toBe(true);
  });
});

describe('OfflineOpLog: legacyBillToAddOp', () => {
  it('旧 SubItem 正确映射为 add op（failed/retryParams/localOnly）', () => {
    const retryParams = {
      amount: 12,
      type_id: 3,
      type_name: '餐饮',
      date: 1700000000000,
      pay_type: 1,
      remark: '午饭',
      client_local_id: 'local_1',
    };
    const op = legacyBillToAddOp('acc', {
      id: -123,
      localId: 'local_1',
      syncStatus: 'failed',
      retryParams,
    });

    expect(op.op).toBe('add');
    expect(op.clientOpId).toBe('local_1');
    expect(op.entityId).toBe('local_1');
    expect(op.baseVersion).toBe(0);
    expect(op.status).toBe('failed');
    expect(op.createdAt).toBe(0);
    expect(op.localOnly).toBe(true);
    expect(op.payload.amount).toBe(12);
    expect(op.payload.client_local_id).toBe('local_1');
    expect(op.retryParams).toEqual(retryParams);

    const positiveBillOp = legacyBillToAddOp('acc', {
      id: 88,
      localId: 'local_2',
      syncStatus: 'syncing',
      retryParams: { amount: 1, client_local_id: 'local_2' },
    });
    expect(positiveBillOp.status).toBe('pending');
    expect(positiveBillOp.localOnly).toBe(false);
  });
});

describe('OfflineOpLog: getPendingOps 合并', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('合并 pending_bills_user 与 offline_ops_user，同 entityId 以 op log 为准', async () => {
    const account = 'user_merge';
    await saveUserPendingBills(account, [
      {
        id: -1,
        localId: 'local_legacy',
        syncStatus: 'failed',
        retryParams: {
          amount: 5,
          type_id: 1,
          type_name: '餐饮',
          date: 1,
          pay_type: 1,
          remark: '',
          client_local_id: 'local_legacy',
        },
      },
      {
        id: -2,
        localId: 'local_dup',
        syncStatus: 'syncing',
        retryParams: {
          amount: 6,
          client_local_id: 'local_dup',
        },
      },
    ]);
    await saveOfflineOps(account, [
      {
        op: 'add',
        clientOpId: 'local_dup',
        entityId: 'local_dup',
        baseVersion: 0,
        payload: { amount: 9, client_local_id: 'local_dup' },
        status: 'pending',
        createdAt: 1,
        localOnly: true,
      },
      {
        op: 'update',
        clientOpId: 'op_u1',
        entityId: '88',
        baseVersion: 0,
        payload: { amount: 7, billId: 88 },
        status: 'pending',
        createdAt: 2,
      },
    ]);

    const ops = await getPendingOps(account);
    expect(ops.map(op => op.entityId)).toEqual(['local_legacy', 'local_dup', '88']);
    expect(ops.find(op => op.entityId === 'local_dup')?.payload.amount).toBe(9);
    expect(ops.find(op => op.entityId === 'local_legacy')?.op).toBe('add');
    expect(ops.find(op => op.entityId === '88')?.op).toBe('update');
  });
});

describe('OfflineOpLog: enqueue 幂等与串行', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('连续 update 合并为一条，delete 覆盖 update', async () => {
    const account = 'user_enqueue';
    const first = await enqueueUpdateOp(account, {
      entityId: '10',
      payload: { amount: 1, remark: 'a', billId: 10 },
    });
    const second = await enqueueUpdateOp(account, {
      entityId: '10',
      payload: { amount: 2, billId: 10 },
    });

    expect(second.op).toBe('update');
    expect(second.clientOpId).toBe(first.clientOpId);
    expect(second.createdAt).toBe(first.createdAt);
    expect(second.payload).toEqual({ amount: 2, remark: 'a', billId: 10 });

    let ops = await loadOfflineOps(account);
    expect(ops).toHaveLength(1);
    expect(ops[0].clientOpId).toBe(first.clientOpId);

    const deleted = await enqueueDeleteOp(account, { entityId: '10', billId: 10 });
    expect(deleted.op).toBe('delete');
    ops = await loadOfflineOps(account);
    expect(ops).toHaveLength(1);
    expect(ops[0].op).toBe('delete');
    expect(ops[0].entityId).toBe('10');
  });

  it('enqueueQueued 串行执行并保持入队顺序', async () => {
    const order: number[] = [];
    await Promise.all([
      enqueueQueued(async () => {
        await new Promise(resolve => setTimeout(resolve, 10));
        order.push(1);
      }),
      enqueueQueued(async () => {
        order.push(2);
      }),
    ]);
    expect(order).toEqual([1, 2]);
  });

  it('并发 enqueueUpdateOp 不同实体都会保留', async () => {
    const account = 'user_concurrent';
    await Promise.all([
      enqueueUpdateOp(account, { entityId: '11', payload: { billId: 11 } }),
      enqueueUpdateOp(account, { entityId: '12', payload: { billId: 12 } }),
    ]);
    const ops = await getPendingOps(account);
    expect(ops.map(op => op.entityId).sort()).toEqual(['11', '12']);
  });
});

describe('OfflineOpLog: syncOfflineOps', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('add 成功删除 op 与 pending bill', async () => {
    const account = 'sync_add_ok';
    await saveUserPendingBills(account, [
      {
        id: -1,
        localId: 'local_ok',
        syncStatus: 'failed',
        retryParams: {
          amount: 12,
          type_id: 1,
          type_name: '餐饮',
          date: 1,
          pay_type: 1,
          remark: '',
          client_local_id: 'local_ok',
        },
      },
    ]);
    const addBill = jest.fn(async () => ({ code: 200, data: { id: 5 } }));
    const res = await syncOfflineOps(account, {
      addBill,
      updateBill: jest.fn(),
      deleteBill: jest.fn(),
    });

    expect(res.syncedAdd).toEqual(['local_ok']);
    expect(res.failed).toEqual([]);
    expect(addBill).toHaveBeenCalledWith(
      expect.objectContaining({ client_local_id: 'local_ok' })
    );
    expect(await getPendingOps(account)).toEqual([]);
    expect(await getUserPendingBills(account)).toEqual([]);
  });

  it('add 失败标记 failed 且保留 op', async () => {
    const account = 'sync_add_fail';
    await saveUserPendingBills(account, [
      {
        id: -1,
        localId: 'local_fail',
        syncStatus: 'syncing',
        retryParams: {
          amount: 8,
          client_local_id: 'local_fail',
        },
      },
    ]);
    const res = await syncOfflineOps(account, {
      addBill: jest.fn(async () => ({ code: 500, msg: '失败' })),
      updateBill: jest.fn(),
      deleteBill: jest.fn(),
    });

    expect(res.syncedAdd).toEqual([]);
    expect(res.failed).toEqual(['local_fail']);
    const ops = await getPendingOps(account);
    expect(ops).toHaveLength(1);
    expect(ops[0].status).toBe('failed');
    const bills = await getUserPendingBills(account);
    expect(bills[0].syncStatus).toBe('failed');
  });

  it('add 抛出 409 业务错误时清除 op 与 pending bill 并记入 tombstonedAdd', async () => {
    const account = 'sync_add_409_throw';
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await saveUserPendingBills(account, [
      {
        id: -1,
        localId: 'local_409_throw',
        syncStatus: 'failed',
        retryParams: {
          amount: 12,
          client_local_id: 'local_409_throw',
        },
      },
    ]);
    const res = await syncOfflineOps(account, {
      addBill: jest.fn(async () => {
        throw new ApiBusinessError(409, '账单已删除，不能重新创建');
      }),
      updateBill: jest.fn(),
      deleteBill: jest.fn(),
    });

    expect(res.syncedAdd).toEqual([]);
    expect(res.failed).toEqual([]);
    expect(res.tombstonedAdd).toEqual(['local_409_throw']);
    expect(await getPendingOps(account)).toEqual([]);
    expect(await getUserPendingBills(account)).toEqual([]);
    warnSpy.mockRestore();
  });

  it('add 返回 409 对象时清除 op 与 pending bill 并记入 tombstonedAdd', async () => {
    const account = 'sync_add_409_res';
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await saveUserPendingBills(account, [
      {
        id: -1,
        localId: 'local_409_res',
        syncStatus: 'failed',
        retryParams: {
          amount: 12,
          client_local_id: 'local_409_res',
        },
      },
    ]);
    const res = await syncOfflineOps(account, {
      addBill: jest.fn(async () => ({ code: 409, msg: '账单已删除，不能重新创建' })),
      updateBill: jest.fn(),
      deleteBill: jest.fn(),
    });

    expect(res.syncedAdd).toEqual([]);
    expect(res.failed).toEqual([]);
    expect(res.tombstonedAdd).toEqual(['local_409_res']);
    expect(await getPendingOps(account)).toEqual([]);
    expect(await getUserPendingBills(account)).toEqual([]);
    warnSpy.mockRestore();
  });

  it('delete 404/不存在视为幂等成功并删除 op', async () => {
    const account = 'sync_delete_ok';
    await enqueueDeleteOp(account, { entityId: '9', billId: 9 });
    const deleteBill = jest.fn(async () => ({ code: 404, msg: '账单不存在' }));
    const res = await syncOfflineOps(account, {
      addBill: jest.fn(),
      updateBill: jest.fn(),
      deleteBill,
    });

    expect(deleteBill).toHaveBeenCalledWith(9, 0);
    expect(res.syncedDelete).toEqual([9]);
    expect(res.failed).toEqual([]);
    expect(await getPendingOps(account)).toEqual([]);
  });

  it('delete 回放收到 404 业务异常时视为幂等成功并删除 op', async () => {
    const account = 'sync_delete_404_thrown';
    await enqueueDeleteOp(account, { entityId: '9', billId: 9 });
    const deleteBill = jest.fn(async () => {
      throw new ApiBusinessError(404, '记录不存在或无权删除');
    });
    const res = await syncOfflineOps(account, {
      addBill: jest.fn(),
      updateBill: jest.fn(),
      deleteBill,
    });

    expect(res.syncedDelete).toEqual([9]);
    expect(res.failed).toEqual([]);
    expect(await getPendingOps(account)).toEqual([]);
  });

  it('delete 回放收到非 404 业务异常时标记 failed 并保留 op', async () => {
    const account = 'sync_delete_other_err';
    const op = await enqueueDeleteOp(account, { entityId: '11', billId: 11 });
    const deleteBill = jest.fn(async () => {
      throw new ApiBusinessError(400, '参数错误');
    });
    const res = await syncOfflineOps(account, {
      addBill: jest.fn(),
      updateBill: jest.fn(),
      deleteBill,
    });

    expect(res.syncedDelete).toEqual([]);
    expect(res.failed).toEqual([op.clientOpId]);
    const ops = await getPendingOps(account);
    expect(ops).toHaveLength(1);
    expect(ops[0].status).toBe('failed');
  });

  it('update 失败保留 op 并标记 failed，异常不抛出', async () => {
    const account = 'sync_update_fail';
    const op = await enqueueUpdateOp(account, {
      entityId: '7',
      payload: { amount: 3, billId: 7 },
    });
    const res = await syncOfflineOps(account, {
      addBill: jest.fn(),
      updateBill: jest.fn(async () => {
        throw new Error('network error');
      }),
      deleteBill: jest.fn(),
    });

    expect(res.syncedUpdate).toEqual([]);
    expect(res.failed).toEqual([op.clientOpId]);
    const ops = await getPendingOps(account);
    expect(ops).toHaveLength(1);
    expect(ops[0].op).toBe('update');
    expect(ops[0].status).toBe('failed');
  });
});

describe('OfflineOpLog: 墓碑与补偿删除', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('补偿 delete op 会进入 getPendingDeletes', async () => {
    const account = 'comp_user';
    const op = await enqueueDeleteOp(account, {
      entityId: '12',
      billId: 12,
      compensation: true,
    });
    expect(op.compensation).toBe(true);
    expect(op.payload.billId).toBe(12);
    const pendingDeletes = await getPendingDeletes(account);
    expect(pendingDeletes.has(12)).toBe(true);
  });

  it('cancelLocalAdd 写墓碑并可被 isCancelled 识别，本地墓碑不进入 pendingDeletes', async () => {
    const account = 'tombstone_user';
    await saveUserPendingBills(account, [
      {
        id: -1,
        localId: 'local_x',
        syncStatus: 'failed',
        retryParams: { amount: 1, client_local_id: 'local_x' },
      },
    ]);
    await cancelLocalAdd(account, 'local_x');

    expect(await isCancelled(account, 'local_x')).toBe(true);
    expect(await getUserPendingBills(account)).toEqual([]);
    const pendingDeletes = await getPendingDeletes(account);
    expect(pendingDeletes.size).toBe(0);
  });
});

describe('OfflineOpLog: updatePendingOpPayload', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('更新本地新增账单的 retryParams 并保留 failed 状态', async () => {
    const account = 'edit_local_user';
    await saveUserPendingBills(account, [
      {
        id: -1,
        localId: 'local_edit',
        type: '旧分类',
        icon: 'icon',
        remark: '旧备注',
        amount: -10,
        typeId: 1,
        date: '1000',
        payType: '1',
        rawAmount: 10,
        syncStatus: 'failed',
        retryParams: {
          amount: 10,
          type_id: 1,
          type_name: '旧分类',
          date: 1000,
          pay_type: 1,
          remark: '旧备注',
          client_local_id: 'local_edit',
        },
      },
    ]);

    await updatePendingOpPayload(account, 'local_edit', {
      amount: 20,
      type_id: 2,
      type_name: '新分类',
      date: 2000,
      pay_type: 1,
      remark: '新备注',
    });

    const bills = await getUserPendingBills(account);
    expect(bills[0].type).toBe('新分类');
    expect(bills[0].remark).toBe('新备注');
    expect(bills[0].rawAmount).toBe(20);
    expect(bills[0].retryParams.amount).toBe(20);
    expect(bills[0].retryParams.client_local_id).toBe('local_edit');
    expect(bills[0].syncStatus).toBe('failed');

    const ops = await getPendingOps(account);
    expect(ops[0].payload.amount).toBe(20);
  });
});

describe('OfflineOpLog: #51 cancelled-add race', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  const makeAddOp = (localId: string, createdAt = 1): OfflineOp => ({
    op: 'add',
    clientOpId: localId,
    entityId: localId,
    baseVersion: 0,
    payload: { client_local_id: localId },
    retryParams: {
      amount: 1,
      type_id: 1,
      type_name: 't',
      date: 1,
      pay_type: 1,
      client_local_id: localId,
    },
    status: 'pending',
    createdAt,
    localOnly: true,
  });

  const makePendingBill = (localId: string): SubItem => ({
    id: -1,
    type: 't',
    icon: '',
    remark: '',
    amount: -1,
    typeId: 1,
    date: '1',
    payType: '1',
    rawAmount: 1,
    syncStatus: 'failed',
    localId,
    retryParams: {
      amount: 1,
      type_id: 1,
      type_name: 't',
      date: 1,
      pay_type: 1,
      client_local_id: localId,
    },
  });

  it('前置检查拦截：add 在途前已被取消时跳过网络请求并清理墓碑', async () => {
    const account = 'race_pre_cancel';
    await enqueuePendingBill(account, makePendingBill('local_pre_cancelled'));
    await saveOfflineOps(account, [
      {
        op: 'update',
        clientOpId: 'op_blocker',
        entityId: '55',
        baseVersion: 0,
        payload: { amount: 1, billId: 55 },
        status: 'pending',
        createdAt: 0,
      },
      makeAddOp('local_pre_cancelled', 1),
    ]);
    const addBill = jest.fn(async () => ({ code: 200, data: { id: 100 } }));
    const updateBill = jest.fn(async () => {
      await cancelLocalAdd(account, 'local_pre_cancelled');
      return { code: 200 };
    });
    const res = await syncOfflineOps(account, {
      addBill,
      updateBill,
      deleteBill: jest.fn(),
    });

    expect(addBill).not.toHaveBeenCalled();
    expect(res.skippedCancelledAdd).toContain('local_pre_cancelled');
    expect(await getPendingOps(account)).toEqual([]);
    expect(await getUserPendingBills(account)).toEqual([]);
  });

  it('响应后检查：取消的 add 转为补偿删除并在下次同步删除服务端账单', async () => {
    const account = 'race_post_cancel';
    await enqueuePendingBill(account, makePendingBill('local_post_cancel'));
    await saveOfflineOps(account, [makeAddOp('local_post_cancel')]);
    const addBill = jest.fn(async () => {
      await cancelLocalAdd(account, 'local_post_cancel');
      return { code: 200, data: { id: 100 } };
    });
    const first = await syncOfflineOps(account, {
      addBill,
      updateBill: jest.fn(),
      deleteBill: jest.fn(),
    });

    expect(first.skippedCancelledAdd).toContain('local_post_cancel');
    expect(first.syncedAdd).toEqual([]);
    expect(addBill).toHaveBeenCalledTimes(1);

    const opsAfterFirst = await getPendingOps(account);
    const compensationOp = opsAfterFirst.find(
      op => op.op === 'delete' && op.entityId === '100'
    );
    expect(compensationOp?.payload.billId).toBe(100);
    expect(compensationOp?.compensation).toBe(true);
    expect(
      opsAfterFirst.some(
        op =>
          op.op === 'delete' &&
          op.entityId === 'local_post_cancel' &&
          !op.payload?.billId
      )
    ).toBe(false);

    const deleteBill = jest.fn(async () => ({ code: 200 }));
    await syncOfflineOps(account, {
      addBill: jest.fn(),
      updateBill: jest.fn(),
      deleteBill,
    });
    expect(deleteBill).toHaveBeenCalledWith(100, 0);
    expect(await getPendingOps(account)).toEqual([]);
  });

  it('in-flight 墓碑保护：add 请求在途时清理不移除墓碑', async () => {
    const account = 'race_inflight';
    await saveOfflineOps(account, [makeAddOp('local_inflight')]);
    let tombstoneSurvivedInFlight = false;
    const addBill = jest.fn(async () => {
      await cancelLocalAdd(account, 'local_inflight');
      await cancelAndCleanupCancelledAddTombstones(account);
      const opsDuringInFlight = await getPendingOps(account);
      tombstoneSurvivedInFlight = opsDuringInFlight.some(
        op =>
          op.op === 'delete' &&
          op.entityId === 'local_inflight' &&
          !op.payload?.billId
      );
      return { code: 500, msg: 'x' };
    });
    const res = await syncOfflineOps(account, {
      addBill,
      updateBill: jest.fn(),
      deleteBill: jest.fn(),
    });

    expect(res.failed).toContain('local_inflight');
    expect(tombstoneSurvivedInFlight).toBe(true);
    // cancelLocalAdd 已移除 add op，请求结束后墓碑失去保护，被末尾清理移除
    expect(await getPendingOps(account)).toEqual([]);
  });

  it('add op 仍存在时清理不移除墓碑', async () => {
    const account = 'cleanup_add_present';
    await saveOfflineOps(account, [
      makeAddOp('local_keep', 1),
      {
        op: 'delete',
        clientOpId: 'op_tomb_keep',
        entityId: 'local_keep',
        baseVersion: 0,
        payload: { client_local_id: 'local_keep' },
        status: 'pending',
        createdAt: 2,
        compensation: true,
      },
    ]);

    await cancelAndCleanupCancelledAddTombstones(account);

    const rawOps = await loadOfflineOps(account);
    expect(
      rawOps.some(
        op =>
          op.op === 'delete' &&
          op.entityId === 'local_keep' &&
          !op.payload?.billId
      )
    ).toBe(true);
    expect(
      rawOps.some(op => op.op === 'add' && op.entityId === 'local_keep')
    ).toBe(true);
  });

  it('isCancelledAddTombstone 纯函数', () => {
    const base = {
      baseVersion: 0,
      status: 'pending' as const,
      createdAt: 1,
    };
    expect(
      isCancelledAddTombstone({
        ...base,
        op: 'delete',
        clientOpId: 'op_local',
        entityId: 'local_x',
        payload: { client_local_id: 'local_x' },
      })
    ).toBe(true);
    expect(
      isCancelledAddTombstone({
        ...base,
        op: 'delete',
        clientOpId: 'op_server',
        entityId: '5',
        payload: { billId: 5 },
      })
    ).toBe(false);
    expect(
      isCancelledAddTombstone({
        ...base,
        op: 'add',
        clientOpId: 'local_x',
        entityId: 'local_x',
        payload: { client_local_id: 'local_x' },
      })
    ).toBe(false);
    expect(
      isCancelledAddTombstone({
        ...base,
        op: 'delete',
        clientOpId: 'op_bill_and_local',
        entityId: 'abc',
        payload: { billId: 99 },
      })
    ).toBe(false);
  });

  it('cancelAndCleanupCancelledAddTombstones 直接单测：移除失效墓碑保留正常 delete', async () => {
    const account = 'cleanup_user';
    await saveOfflineOps(account, [
      {
        op: 'delete',
        clientOpId: 'op_tomb_local_gone',
        entityId: 'local_gone',
        baseVersion: 0,
        payload: { client_local_id: 'local_gone' },
        status: 'pending',
        createdAt: 1,
        compensation: true,
      },
      {
        op: 'delete',
        clientOpId: 'op_del_7',
        entityId: '7',
        baseVersion: 0,
        payload: { billId: 7 },
        status: 'pending',
        createdAt: 2,
      },
    ]);

    await cancelAndCleanupCancelledAddTombstones(account);

    const ops = await getPendingOps(account);
    expect(ops).toHaveLength(1);
    expect(ops[0].entityId).toBe('7');
    expect(ops[0].op).toBe('delete');
  });
});

describe('OfflineOpLog: #58 乐观锁 409 冲突', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('update 回放携带 base_version 并成功清除 op', async () => {
    const account = 'optlock_update_ok';
    await enqueueUpdateOp(account, {
      entityId: '7',
      payload: { amount: 3, billId: 7 },
      baseVersion: 4,
    });
    const updateBill = jest.fn(async () => ({ code: 200 }));
    const res = await syncOfflineOps(account, {
      addBill: jest.fn(),
      updateBill,
      deleteBill: jest.fn(),
    });

    expect(updateBill).toHaveBeenCalledWith(
      expect.objectContaining({ id: 7, base_version: 4 })
    );
    expect(res.syncedUpdate).toContain(7);
    expect(await getPendingOps(account)).toEqual([]);
  });

  it('update 抛 409 时持久化为待确认冲突，且后续同步不再自动重放', async () => {
    const account = 'optlock_update_409';
    const op = await enqueueUpdateOp(account, {
      entityId: '7',
      payload: { amount: 3, billId: 7 },
      baseVersion: 4,
    });
    const updateBill = jest.fn(async () => {
      throw new ApiBusinessError(409, '冲突', {
        current: { id: 7, version: 5, type_name: '餐饮' },
      });
    });
    const res = await syncOfflineOps(account, {
      addBill: jest.fn(),
      updateBill,
      deleteBill: jest.fn(),
    });

    expect(res.syncedUpdate).toEqual([]);
    expect(res.failed).toEqual([]);
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0]).toMatchObject({
      clientOpId: op.clientOpId,
      op: 'update',
      entityId: '7',
      billId: 7,
    });
    expect(res.conflicts[0].current.version).toBe(5);

    const ops = await getPendingOps(account);
    expect(ops).toHaveLength(1);
    expect(ops[0].status).toBe('conflict');
    expect(ops[0].conflictCurrent.version).toBe(5);

    updateBill.mockClear();
    const res2 = await syncOfflineOps(account, {
      addBill: jest.fn(),
      updateBill,
      deleteBill: jest.fn(),
    });
    expect(updateBill).not.toHaveBeenCalled();
    expect(res2.conflicts).toEqual([]);
    expect(res2.failed).toEqual([]);
  });

  it('delete 返回 409 对象时记录冲突并保留 op', async () => {
    const account = 'optlock_delete_res_409';
    const op = await enqueueDeleteOp(account, { entityId: '9', billId: 9 });
    const deleteBill = jest.fn(async () => ({
      code: 409,
      msg: '冲突',
      data: { id: 9, version: 2, deleted_at: '2026-12-30 10:00:00' },
    }));
    const res = await syncOfflineOps(account, {
      addBill: jest.fn(),
      updateBill: jest.fn(),
      deleteBill,
    });

    expect(deleteBill).toHaveBeenCalledWith(9, 0);
    expect(res.syncedDelete).toEqual([]);
    expect(res.failed).toEqual([]);
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0]).toMatchObject({
      clientOpId: op.clientOpId,
      op: 'delete',
      entityId: '9',
      billId: 9,
    });
    expect(res.conflicts[0].current.version).toBe(2);
    const ops = await getPendingOps(account);
    expect(ops).toHaveLength(1);
    expect(ops[0].status).toBe('conflict');
    expect(ops[0].conflictCurrent.version).toBe(2);
  });

  it('delete 抛 409 业务错误时同样进入 conflicts', async () => {
    const account = 'optlock_delete_409_throw';
    const op = await enqueueDeleteOp(account, { entityId: '9', billId: 9 });
    const deleteBill = jest.fn(async () => {
      throw new ApiBusinessError(409, '冲突', { id: 9, version: 2 });
    });
    const res = await syncOfflineOps(account, {
      addBill: jest.fn(),
      updateBill: jest.fn(),
      deleteBill,
    });

    expect(res.syncedDelete).toEqual([]);
    expect(res.failed).toEqual([]);
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0]).toMatchObject({
      clientOpId: op.clientOpId,
      op: 'delete',
      billId: 9,
    });
    expect(res.conflicts[0].current.version).toBe(2);
    expect((await getPendingOps(account))[0].status).toBe('conflict');
  });

  it('resolveOfflineOpConflict server 模式移除 op 并返回 null', async () => {
    const account = 'optlock_resolve_server';
    const op = await enqueueUpdateOp(account, {
      entityId: '7',
      payload: { amount: 3, billId: 7 },
      baseVersion: 4,
    });
    await markOfflineOpConflict(account, op.clientOpId, { id: 7, version: 5 });

    const resolved = await resolveOfflineOpConflict(account, op.clientOpId, 'server');
    expect(resolved).toBeNull();
    expect(await getPendingOps(account)).toEqual([]);
  });

  it('resolveOfflineOpConflict override 模式回写新版本并以 base_version=5 重放成功', async () => {
    const account = 'optlock_resolve_override';
    const op = await enqueueUpdateOp(account, {
      entityId: '7',
      payload: { amount: 3, billId: 7 },
      baseVersion: 4,
    });
    await markOfflineOpConflict(account, op.clientOpId, { id: 7, version: 5 });

    const resolved = await resolveOfflineOpConflict(account, op.clientOpId, 'override');
    expect(resolved).not.toBeNull();
    expect(resolved?.baseVersion).toBe(5);
    expect(resolved?.status).toBe('pending');
    expect(resolved?.conflictCurrent).toBeUndefined();

    const updateBill = jest.fn(async () => ({ code: 200 }));
    const res = await syncOfflineOps(account, {
      addBill: jest.fn(),
      updateBill,
      deleteBill: jest.fn(),
    });
    expect(updateBill).toHaveBeenCalledWith(
      expect.objectContaining({ id: 7, base_version: 5 })
    );
    expect(res.syncedUpdate).toContain(7);
    expect(await getPendingOps(account)).toEqual([]);
  });
});

describe('OfflineOpLog: getPendingUpdates', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('返回 update op 的 billId 与归一后的 payload（pay_type/amount 字符串转 number）', async () => {
    const account = 'pending_updates_normalize';
    await enqueueUpdateOp(account, {
      entityId: '21',
      payload: { amount: 88, pay_type: 1, remark: '午饭', billId: 21 },
    });
    // 模拟历史持久化中 pay_type/amount 为字符串的数据
    const rawOps = await loadOfflineOps(account);
    rawOps[0].payload = { ...rawOps[0].payload, amount: '66', pay_type: '2' } as unknown as OfflineOp['payload'];
    await saveOfflineOps(account, rawOps);

    const updates = await getPendingUpdates(account);
    expect(updates).toHaveLength(1);
    expect(updates[0].billId).toBe(21);
    expect(updates[0].payload.amount).toBe(66);
    expect(updates[0].payload.pay_type).toBe(2);
    expect(updates[0].payload.remark).toBe('午饭');
  });

  it('无 update op 或仅有 delete op 时返回 []', async () => {
    const account = 'pending_updates_empty';
    expect(await getPendingUpdates(account)).toEqual([]);

    await enqueueDeleteOp(account, { entityId: '30', billId: 30 });
    expect(await getPendingUpdates(account)).toEqual([]);
  });

  it('entityId 非数字且无有效 billId 的 update 被过滤', async () => {
    const account = 'pending_updates_bad_entity';
    await saveOfflineOps(account, [
      makeUpdateOp({ entityId: 'local_abc', payload: { amount: 5 } }),
      makeUpdateOp({ clientOpId: 'op_ok', entityId: '32', payload: { amount: 7 }, createdAt: 20 }),
    ]);

    const updates = await getPendingUpdates(account);
    expect(updates).toHaveLength(1);
    expect(updates[0].billId).toBe(32);
  });

  it('同 billId 多条 update 保留 createdAt 最大者，结果按 createdAt 升序', async () => {
    const account = 'pending_updates_dedup';
    await saveOfflineOps(account, [
      makeUpdateOp({ clientOpId: 'op_new', entityId: '40', payload: { amount: 40, billId: 40 }, createdAt: 300 }),
      makeUpdateOp({ clientOpId: 'op_other', entityId: '41', payload: { amount: 10, billId: 41 }, createdAt: 100 }),
      makeUpdateOp({ clientOpId: 'op_old', entityId: '40_old', payload: { amount: 12, billId: 40 }, createdAt: 200 }),
    ]);

    const updates = await getPendingUpdates(account);
    expect(updates).toHaveLength(2);
    expect(updates.map(u => u.billId)).toEqual([41, 40]);
    expect(updates[1].payload.amount).toBe(40);
  });
});
