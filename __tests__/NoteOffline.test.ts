import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  buildNoteDisplayList,
  enqueueNoteAdd,
  enqueueNoteDelete,
  enqueueNoteUpdate,
  getPendingNoteConflicts,
  loadNoteOps,
  loadNotesCache,
  markNoteOpConflict,
  performNotesSync,
  removeAllNoteOps,
  resolveNoteConflict,
  saveNoteOps,
  saveNotesCache,
} from '../utils/noteOffline';
import type { NoteOfflineOp, NoteSyncDeps } from '../utils/noteOffline';
import { getNotesCacheKey, getNotesOpsKey } from '../utils/storage';
import { ApiBusinessError } from '../request';
import type { NoteItem } from '../types/note';

const ACCOUNT = 'acc_note_offline_test';

const makeNote = (overrides: Partial<NoteItem> & { id: number }): NoteItem => ({
  content: `笔记 ${overrides.id}`,
  create_time: 1000 + overrides.id,
  update_time: 2000 + overrides.id,
  version: 1,
  ...overrides,
});

const makeSyncDeps = (overrides: Partial<NoteSyncDeps> = {}): NoteSyncDeps => ({
  addNote: jest.fn(async () => ({ id: 101, version: 0, create_time: 11, update_time: 12 })),
  updateNote: jest.fn(async (id: number) => ({ id, version: 2, update_time: 22 })),
  deleteNote: jest.fn(async () => ({})),
  ...overrides,
});

describe('noteOffline：笔记本地缓存 + 离线队列 + 冲突控制', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    jest.useFakeTimers({ now: new Date(2026, 11, 31, 10, 0, 0) });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('入队合并：add 后 update 合并进 add；update 保留 baseVersion；delete 覆盖 update；本地 add 删除不产生 delete', async () => {
    const addOp = await enqueueNoteAdd(ACCOUNT, '第一版', 1000);
    const mergedIntoAdd = await enqueueNoteUpdate(ACCOUNT, {
      entityId: addOp.entityId,
      content: '第二版',
    });
    let ops = await loadNoteOps(ACCOUNT);
    expect(ops).toHaveLength(1);
    expect(mergedIntoAdd?.op).toBe('add');
    expect(mergedIntoAdd?.clientOpId).toBe(addOp.clientOpId);
    expect(mergedIntoAdd?.createdAt).toBe(1000);
    expect(mergedIntoAdd?.content).toBe('第二版');

    // 服务端笔记 update 合并保留原 baseVersion/clientOpId/createdAt
    jest.setSystemTime(2000);
    const firstUpdate = await enqueueNoteUpdate(ACCOUNT, {
      entityId: '10',
      noteId: 10,
      content: '服务端笔记第一改',
      baseVersion: 4,
    });
    jest.setSystemTime(3000);
    await enqueueNoteUpdate(ACCOUNT, {
      entityId: '10',
      noteId: 10,
      content: '服务端笔记第二改',
      baseVersion: 9,
    });
    ops = (await loadNoteOps(ACCOUNT)).filter(op => op.entityId === '10');
    expect(ops).toHaveLength(1);
    expect(ops[0].content).toBe('服务端笔记第二改');
    expect(ops[0].baseVersion).toBe(4);
    expect(ops[0].clientOpId).toBe(firstUpdate?.clientOpId);
    expect(ops[0].createdAt).toBe(2000);

    // delete 覆盖 update
    await enqueueNoteDelete(ACCOUNT, { entityId: '10', noteId: 10, baseVersion: 4 });
    ops = await loadNoteOps(ACCOUNT);
    const for10 = ops.filter(op => op.entityId === '10');
    expect(for10).toHaveLength(1);
    expect(for10[0].op).toBe('delete');

    // 已存在 delete 时 update 不生效
    const updateAfterDelete = await enqueueNoteUpdate(ACCOUNT, {
      entityId: '10',
      noteId: 10,
      content: '删除后还想改',
    });
    expect(updateAfterDelete?.op).toBe('delete');
    expect((await loadNoteOps(ACCOUNT)).filter(op => op.entityId === '10')).toHaveLength(1);

    // 本地未同步新增直接删除：不产生 delete op
    const localDeleteResult = await enqueueNoteDelete(ACCOUNT, {
      entityId: addOp.entityId,
    });
    expect(localDeleteResult).toBeNull();
    ops = await loadNoteOps(ACCOUNT);
    expect(ops.some(op => op.entityId === addOp.entityId)).toBe(false);
    expect(ops).toHaveLength(1); // 只剩 entityId '10' 的 delete
  });

  it('buildNoteDisplayList：叠加 add/update/delete/conflict 且不修改入参', () => {
    const cache = [
      makeNote({ id: 1, content: '缓存1' }),
      makeNote({ id: 2, content: '缓存2' }),
      makeNote({ id: 3, content: '缓存3' }),
    ];
    const ops: NoteOfflineOp[] = [
      {
        op: 'add',
        clientOpId: 'local_1',
        entityId: 'local_1',
        content: '本地新增',
        status: 'pending',
        createdAt: 500,
      },
      {
        op: 'update',
        clientOpId: 'op_u1',
        entityId: '1',
        noteId: 1,
        content: '本地改1',
        baseVersion: 1,
        status: 'pending',
        createdAt: 600,
      },
      {
        op: 'delete',
        clientOpId: 'op_d2',
        entityId: '2',
        noteId: 2,
        baseVersion: 1,
        status: 'pending',
        createdAt: 700,
      },
      {
        op: 'update',
        clientOpId: 'op_u3',
        entityId: '3',
        noteId: 3,
        content: '冲突改3',
        baseVersion: 1,
        status: 'conflict',
        createdAt: 800,
      },
    ];
    const cacheSnapshot = JSON.parse(JSON.stringify(cache));
    const opsSnapshot = JSON.parse(JSON.stringify(ops));

    const display = buildNoteDisplayList(cache, ops);

    expect(cache).toEqual(cacheSnapshot);
    expect(ops).toEqual(opsSnapshot);

    expect(display).toHaveLength(3); // 1 add + 2 剩余缓存（id 2 被删）
    expect(display[0].localId).toBe('local_1');
    expect(display[0].content).toBe('本地新增');
    expect(display[0].syncStatus).toBe('pending');
    expect(display[1]).toMatchObject({ id: 1, content: '本地改1', syncStatus: 'pending' });
    expect(display[2]).toMatchObject({ id: 3, content: '冲突改3', syncStatus: 'conflict' });
    expect(display.some(item => item.id === 2)).toBe(false);
  });

  it('performNotesSync：add 成功移除 op、写入服务端缓存并返回 syncedAdd', async () => {
    const addOp = await enqueueNoteAdd(ACCOUNT, '同步新增', 1000);
    const deps = makeSyncDeps({
      addNote: jest.fn(async () => ({
        id: 88,
        version: 0,
        create_time: 12345,
        update_time: 12346,
      })),
    });

    const result = await performNotesSync(ACCOUNT, deps);

    expect(deps.addNote).toHaveBeenCalledWith('同步新增');
    expect(result.syncedAdd).toEqual([addOp.entityId]);
    expect(result.failed).toEqual([]);
    expect(await loadNoteOps(ACCOUNT)).toHaveLength(0);
    const cache = await loadNotesCache(ACCOUNT);
    expect(cache).toEqual([
      {
        id: 88,
        content: '同步新增',
        create_time: 12345,
        update_time: 12346,
        version: 0,
      },
    ]);
  });

  it('performNotesSync：update 成功移除 op 并更新缓存内容与版本', async () => {
    await saveNotesCache(ACCOUNT, [makeNote({ id: 7, content: '旧内容', version: 3 })]);
    await enqueueNoteUpdate(ACCOUNT, {
      entityId: '7',
      noteId: 7,
      content: '新内容',
      baseVersion: 3,
    });
    const deps = makeSyncDeps({
      updateNote: jest.fn(async () => ({ id: 7, version: 4, update_time: 9999 })),
    });

    const result = await performNotesSync(ACCOUNT, deps);

    expect(deps.updateNote).toHaveBeenCalledWith(7, '新内容', 3);
    expect(result.syncedUpdate).toEqual([7]);
    expect(await loadNoteOps(ACCOUNT)).toHaveLength(0);
    const cache = await loadNotesCache(ACCOUNT);
    expect(cache[0]).toMatchObject({
      id: 7,
      content: '新内容',
      version: 4,
      update_time: 9999,
    });
  });

  it('performNotesSync：update 409（reject ApiBusinessError 与 resolve code 409）进入 conflict 且不再重放', async () => {
    await saveNotesCache(ACCOUNT, [makeNote({ id: 7, content: '旧内容', version: 3 })]);
    const current = makeNote({ id: 7, content: '服务端内容', version: '7' as any });
    const serverOp = await enqueueNoteUpdate(ACCOUNT, {
      entityId: '7',
      noteId: 7,
      content: '本机冲突内容',
      baseVersion: 3,
    });
    const deps = makeSyncDeps({
      updateNote: jest.fn(async () => {
        throw new ApiBusinessError(409, '版本冲突', { current });
      }),
    });

    const first = await performNotesSync(ACCOUNT, deps);
    expect(first.conflicts).toHaveLength(1);
    expect(first.conflicts[0]).toMatchObject({
      clientOpId: serverOp?.clientOpId,
      op: 'update',
      entityId: '7',
      localContent: '本机冲突内容',
    });
    expect(first.conflicts[0].current?.version).toBe(7);

    let ops = await loadNoteOps(ACCOUNT);
    expect(ops[0].status).toBe('conflict');
    expect(ops[0].conflictCurrent?.content).toBe('服务端内容');
    expect((ops[0].conflictCurrent?.version as any)).toBe(7);

    // 再次同步不重放 conflict op
    const second = await performNotesSync(ACCOUNT, deps);
    expect(deps.updateNote).toHaveBeenCalledTimes(1);
    expect(second.conflicts).toHaveLength(0);

    // resolve { code: 409, data: { current } } 形式同样进冲突
    await enqueueNoteUpdate(ACCOUNT, { entityId: '8', noteId: 8, content: '改8', baseVersion: 1 });
    const depsResolve409 = makeSyncDeps({
      updateNote: jest.fn(async () => ({
        code: 409,
        data: { current: makeNote({ id: 8, content: '服务端8', version: 12 }) },
      })),
    });
    const third = await performNotesSync(ACCOUNT, depsResolve409);
    expect(third.conflicts).toHaveLength(1);
    expect(third.conflicts[0].noteId).toBe(8);
    ops = await loadNoteOps(ACCOUNT);
    expect(ops.find(op => op.entityId === '8')?.status).toBe('conflict');
  });

  it('performNotesSync：delete 成功与 delete 404 均移除 op 与缓存项', async () => {
    await saveNotesCache(ACCOUNT, [makeNote({ id: 20 }), makeNote({ id: 21 })]);
    await enqueueNoteDelete(ACCOUNT, { entityId: '20', noteId: 20, baseVersion: 1 });
    await enqueueNoteDelete(ACCOUNT, { entityId: '21', noteId: 21, baseVersion: 1 });
    const deps = makeSyncDeps({
      deleteNote: jest.fn(async (id: number) => {
        if (id === 21) throw new ApiBusinessError(404, '记录不存在');
        return {};
      }),
    });

    const result = await performNotesSync(ACCOUNT, deps);

    expect(result.syncedDelete.sort()).toEqual([20, 21]);
    expect(result.failed).toEqual([]);
    expect(await loadNoteOps(ACCOUNT)).toHaveLength(0);
    expect(await loadNotesCache(ACCOUNT)).toHaveLength(0);
  });

  it('performNotesSync：网络错误将 op 标为 failed 且不阻断后续 op', async () => {
    await saveNotesCache(ACCOUNT, [makeNote({ id: 30 })]);
    const failedUpdate = await enqueueNoteUpdate(ACCOUNT, {
      entityId: '30',
      noteId: 30,
      content: '断网修改',
      baseVersion: 1,
    });
    const laterTs = Date.now() + 10000;
    jest.setSystemTime(laterTs);
    const addOp = await enqueueNoteAdd(ACCOUNT, '后续新增', laterTs);

    const deps = makeSyncDeps({
      updateNote: jest.fn(async () => {
        throw new Error('NETWORK_UNAVAILABLE');
      }),
    });
    const result = await performNotesSync(ACCOUNT, deps);

    expect(result.failed).toContain(failedUpdate?.clientOpId);
    expect(result.syncedAdd).toEqual([addOp.entityId]);
    const ops = await loadNoteOps(ACCOUNT);
    expect(ops).toHaveLength(1);
    expect(ops[0].status).toBe('failed');
  });

  it('resolveNoteConflict override：baseVersion 改为 current.version 并清冲突字段，再 sync 用新基准提交', async () => {
    await saveNotesCache(ACCOUNT, [makeNote({ id: 40, content: '旧', version: 2 })]);
    const current = makeNote({ id: 40, content: '服务端新内容', version: 7 });
    const op = await enqueueNoteUpdate(ACCOUNT, {
      entityId: '40',
      noteId: 40,
      content: '本机坚持内容',
      baseVersion: 2,
    });
    const conflictDeps = makeSyncDeps({
      updateNote: jest.fn(async () => {
        throw new ApiBusinessError(409, '冲突', { current });
      }),
    });
    await performNotesSync(ACCOUNT, conflictDeps);

    const resolved = await resolveNoteConflict(ACCOUNT, op!.clientOpId, 'override');
    expect(resolved?.status).toBe('pending');
    expect(resolved?.baseVersion).toBe(7);
    expect(resolved?.conflictCurrent).toBeUndefined();
    expect(resolved?.conflictAt).toBeUndefined();

    const retryDeps = makeSyncDeps({
      updateNote: jest.fn(async () => ({ id: 40, version: 8, update_time: 777 })),
    });
    const retryResult = await performNotesSync(ACCOUNT, retryDeps);
    expect(retryDeps.updateNote).toHaveBeenCalledWith(40, '本机坚持内容', 7);
    expect(retryResult.syncedUpdate).toEqual([40]);
    expect(await loadNoteOps(ACCOUNT)).toHaveLength(0);
  });

  it('resolveNoteConflict server：移除 op 并把缓存恢复为 conflictCurrent', async () => {
    await saveNotesCache(ACCOUNT, [makeNote({ id: 50, content: '本地覆盖后旧缓存', version: 2 })]);
    const current = makeNote({ id: 50, content: '服务端权威内容', version: 5 });
    const op = await enqueueNoteUpdate(ACCOUNT, {
      entityId: '50',
      noteId: 50,
      content: '被放弃的本机内容',
      baseVersion: 2,
    });
    await markNoteOpConflict(ACCOUNT, op!.clientOpId, current);

    const result = await resolveNoteConflict(ACCOUNT, op!.clientOpId, 'server');
    expect(result).toBeNull();
    expect(await loadNoteOps(ACCOUNT)).toHaveLength(0);
    const cache = await loadNotesCache(ACCOUNT);
    expect(cache).toHaveLength(1);
    expect(cache[0].content).toBe('服务端权威内容');
    expect(cache[0].version).toBe(5);
  });

  it('getPendingNoteConflicts 返回正确字段映射；缓存/队列损坏数据容错为空数组', async () => {
    const current = makeNote({ id: 60, content: '服务端60', version: 4 });
    const op = await enqueueNoteUpdate(ACCOUNT, {
      entityId: '60',
      noteId: 60,
      content: '本机60',
      baseVersion: 3,
    });
    await markNoteOpConflict(ACCOUNT, op!.clientOpId, current);

    const conflicts = await getPendingNoteConflicts(ACCOUNT);
    expect(conflicts).toEqual([
      {
        clientOpId: op!.clientOpId,
        op: 'update',
        entityId: '60',
        noteId: 60,
        localContent: '本机60',
        current,
      },
    ]);

    await AsyncStorage.setItem(getNotesCacheKey(ACCOUNT), '{bad json');
    await AsyncStorage.setItem(getNotesOpsKey(ACCOUNT), JSON.stringify({ not: 'array' }));
    await expect(loadNotesCache(ACCOUNT)).resolves.toEqual([]);
    await expect(loadNoteOps(ACCOUNT)).resolves.toEqual([]);

    await saveNoteOps(ACCOUNT, [{ ...op!, op: 'delete', status: 'pending' }]);
    await removeAllNoteOps(ACCOUNT);
    await expect(loadNoteOps(ACCOUNT)).resolves.toEqual([]);
  });
});
