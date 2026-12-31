import AsyncStorage from '@react-native-async-storage/async-storage';
import { getApiBusinessErrorCode } from '../request';
import {
  addNote as defaultAddNote,
  updateNote as defaultUpdateNote,
  deleteNote as defaultDeleteNote,
} from '../services/note';
import { getNotesCacheKey, getNotesOpsKey } from './storage';
import { enqueueQueued } from './pendingBillQueue';
import type { NoteItem } from '../types/note';

export type NoteOpType = 'add' | 'update' | 'delete';
export type NoteOpStatus = 'pending' | 'failed' | 'conflict';

export interface NoteOfflineOp {
  op: NoteOpType;
  clientOpId: string; // add 为 localId；update/delete 为 note_op_<ts>_<rand>
  entityId: string; // add 为 localId；update/delete 为 String(noteId)
  localId?: string; // add 专用
  noteId?: number; // update/delete 专用（server id）
  content?: string; // add/update 专用
  baseVersion?: number; // update/delete 乐观锁基准；缺省 0
  status: NoteOpStatus;
  createdAt: number;
  conflictCurrent?: NoteItem | null;
  conflictAt?: number;
}

export interface NoteDisplayItem extends NoteItem {
  localId?: string; // 本地未同步新增才有
  syncStatus?: NoteOpStatus; // 有待同步/失败/冲突 op 的条目才有
}

export interface NoteConflict {
  clientOpId: string;
  op: NoteOpType;
  entityId: string;
  noteId?: number;
  localContent?: string;
  current: NoteItem | null;
}

export interface NoteSyncDeps {
  addNote: (content: string) => Promise<any>;
  updateNote: (id: number, content: string, baseVersion?: number) => Promise<any>;
  deleteNote: (id: number, baseVersion?: number) => Promise<any>;
}

export interface NoteSyncResult {
  syncedAdd: string[];
  syncedUpdate: number[];
  syncedDelete: number[];
  failed: string[];
  conflicts: NoteConflict[];
}

const defaultDeps: NoteSyncDeps = {
  addNote: defaultAddNote,
  updateNote: defaultUpdateNote,
  deleteNote: defaultDeleteNote,
};

// ---------- 内部 raw 读写（不排队，只允许在 enqueueQueued 回调内或公共排队 API 内使用） ----------

async function readRawNotesCache(account: string): Promise<NoteItem[]> {
  try {
    const raw = await AsyncStorage.getItem(getNotesCacheKey(account));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is NoteItem =>
        item !== null &&
        typeof item === 'object' &&
        typeof item.id === 'number' &&
        typeof item.content === 'string'
    );
  } catch (error) {
    console.error('Failed to load notes cache', error);
    return [];
  }
}

async function writeRawNotesCache(account: string, items: NoteItem[]): Promise<void> {
  await AsyncStorage.setItem(getNotesCacheKey(account), JSON.stringify(items));
}

async function readRawNoteOps(account: string): Promise<NoteOfflineOp[]> {
  try {
    const raw = await AsyncStorage.getItem(getNotesOpsKey(account));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is NoteOfflineOp =>
        item !== null &&
        typeof item === 'object' &&
        (item.op === 'add' || item.op === 'update' || item.op === 'delete') &&
        typeof item.clientOpId === 'string' &&
        typeof item.entityId === 'string'
    );
  } catch (error) {
    console.error('Failed to load note ops', error);
    return [];
  }
}

async function writeRawNoteOps(account: string, ops: NoteOfflineOp[]): Promise<void> {
  await AsyncStorage.setItem(getNotesOpsKey(account), JSON.stringify(ops));
}

const upsertCacheItemQueued = async (account: string, item: NoteItem): Promise<void> => {
  await enqueueQueued(async () => {
    const cache = await readRawNotesCache(account);
    const index = cache.findIndex(c => c.id === item.id);
    const next = cache.slice();
    if (index >= 0) {
      next[index] = { ...next[index], ...item };
    } else {
      next.push({ ...item });
    }
    await writeRawNotesCache(account, next);
  });
};

const removeCacheItemQueued = async (account: string, noteId: number): Promise<void> => {
  await enqueueQueued(async () => {
    const cache = await readRawNotesCache(account);
    const next = cache.filter(item => item.id !== noteId);
    if (next.length !== cache.length) {
      await writeRawNotesCache(account, next);
    }
  });
};

const applyUpdateToCacheQueued = async (
  account: string,
  noteId: number,
  op: NoteOfflineOp,
  data: any
): Promise<void> => {
  await enqueueQueued(async () => {
    const cache = await readRawNotesCache(account);
    const existing = cache.find(item => item.id === noteId);
    const nowTs = Date.now();
    const updated: NoteItem = existing
      ? {
          ...existing,
          content: op.content ?? existing.content,
          update_time: data?.update_time ?? existing.update_time ?? nowTs,
          version: data?.version ?? (op.baseVersion ?? 0) + 1,
        }
      : {
          id: noteId,
          content: op.content ?? '',
          create_time: data?.create_time ?? nowTs,
          update_time: data?.update_time ?? nowTs,
          version: data?.version ?? (op.baseVersion ?? 0) + 1,
        };
    const next = cache.slice();
    const index = next.findIndex(item => item.id === noteId);
    if (index >= 0) next[index] = updated;
    else next.push(updated);
    await writeRawNotesCache(account, next);
  });
};

// ---------- ID 与公共排队 API ----------

export function newNoteLocalId(): string {
  return `note_local_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

export function newNoteOpId(): string {
  return `note_op_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

export function loadNotesCache(account: string): Promise<NoteItem[]> {
  return enqueueQueued(() => readRawNotesCache(account));
}

export function saveNotesCache(account: string, items: NoteItem[]): Promise<void> {
  return enqueueQueued(() => writeRawNotesCache(account, items));
}

export function loadNoteOps(account: string): Promise<NoteOfflineOp[]> {
  return enqueueQueued(() => readRawNoteOps(account));
}

export function saveNoteOps(account: string, ops: NoteOfflineOp[]): Promise<void> {
  return enqueueQueued(() => writeRawNoteOps(account, ops));
}

export function enqueueNoteAdd(
  account: string,
  content: string,
  now: number = Date.now()
): Promise<NoteOfflineOp> {
  return enqueueQueued(async () => {
    const localId = newNoteLocalId();
    const op: NoteOfflineOp = {
      op: 'add',
      clientOpId: localId,
      entityId: localId,
      localId,
      content,
      baseVersion: 0,
      status: 'pending',
      createdAt: now,
    };
    const ops = await readRawNoteOps(account);
    await writeRawNoteOps(account, [...ops, op]);
    return op;
  });
}

export function enqueueNoteUpdate(
  account: string,
  input: { entityId: string; noteId?: number; content: string; baseVersion?: number }
): Promise<NoteOfflineOp | null> {
  return enqueueQueued(async () => {
    const ops = await readRawNoteOps(account);
    const entityId = String(input.entityId);
    const index = ops.findIndex(item => item.entityId === entityId);
    const existing = index >= 0 ? ops[index] : undefined;

    if (existing && existing.op === 'delete') {
      return existing;
    }

    if (existing && existing.op === 'add') {
      const merged: NoteOfflineOp = {
        ...existing,
        content: input.content,
        status: 'pending',
      };
      delete merged.conflictCurrent;
      delete merged.conflictAt;
      const nextOps = ops.slice();
      nextOps[index] = merged;
      await writeRawNoteOps(account, nextOps);
      return merged;
    }

    if (existing && existing.op === 'update') {
      const merged: NoteOfflineOp = {
        ...existing,
        content: input.content,
        status: 'pending',
      };
      delete merged.conflictCurrent;
      delete merged.conflictAt;
      const nextOps = ops.slice();
      nextOps[index] = merged;
      await writeRawNoteOps(account, nextOps);
      return merged;
    }

    const created: NoteOfflineOp = {
      op: 'update',
      clientOpId: newNoteOpId(),
      entityId,
      noteId: input.noteId ?? Number(entityId),
      content: input.content,
      baseVersion: input.baseVersion ?? 0,
      status: 'pending',
      createdAt: Date.now(),
    };
    await writeRawNoteOps(account, [...ops, created]);
    return created;
  });
}

export function enqueueNoteDelete(
  account: string,
  input: { entityId: string; noteId?: number; baseVersion?: number }
): Promise<NoteOfflineOp | null> {
  return enqueueQueued(async () => {
    const ops = await readRawNoteOps(account);
    const entityId = String(input.entityId);
    const existingDelete = ops.find(item => item.entityId === entityId && item.op === 'delete');
    const remaining = ops.filter(item => item.entityId !== entityId);

    const localOnly = input.noteId === undefined && !Number.isFinite(Number(entityId));
    if (localOnly) {
      await writeRawNoteOps(account, remaining);
      return null;
    }

    if (existingDelete) {
      const merged: NoteOfflineOp = {
        ...existingDelete,
        baseVersion: input.baseVersion ?? existingDelete.baseVersion ?? 0,
        status: 'pending',
      };
      delete merged.conflictCurrent;
      delete merged.conflictAt;
      const nextOps = [...remaining, merged].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
      await writeRawNoteOps(account, nextOps);
      return merged;
    }

    const created: NoteOfflineOp = {
      op: 'delete',
      clientOpId: newNoteOpId(),
      entityId,
      noteId: input.noteId ?? Number(entityId),
      baseVersion: input.baseVersion ?? 0,
      status: 'pending',
      createdAt: Date.now(),
    };
    const nextOps = [...remaining, created].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
    await writeRawNoteOps(account, nextOps);
    return created;
  });
}

export function removeNoteOp(account: string, clientOpId: string): Promise<void> {
  return enqueueQueued(async () => {
    const ops = await readRawNoteOps(account);
    const nextOps = ops.filter(op => op.clientOpId !== clientOpId);
    if (nextOps.length !== ops.length) {
      await writeRawNoteOps(account, nextOps);
    }
  });
}

export function removeAllNoteOps(account: string): Promise<void> {
  return enqueueQueued(() => writeRawNoteOps(account, []));
}

export function markNoteOpStatus(
  account: string,
  clientOpId: string,
  status: 'pending' | 'failed'
): Promise<void> {
  return enqueueQueued(async () => {
    const ops = await readRawNoteOps(account);
    let changed = false;
    const nextOps = ops.map(op => {
      if (op.clientOpId === clientOpId) {
        changed = true;
        return { ...op, status };
      }
      return op;
    });
    if (changed) {
      await writeRawNoteOps(account, nextOps);
    }
  });
}

export function markNoteOpConflict(
  account: string,
  clientOpId: string,
  current: NoteItem | null
): Promise<void> {
  return enqueueQueued(async () => {
    const ops = await readRawNoteOps(account);
    let changed = false;
    const nextOps = ops.map(op => {
      if (op.clientOpId === clientOpId) {
        changed = true;
        return {
          ...op,
          status: 'conflict' as const,
          conflictCurrent: current ?? null,
          conflictAt: Date.now(),
        };
      }
      return op;
    });
    if (changed) {
      await writeRawNoteOps(account, nextOps);
    }
  });
}

export function resolveNoteConflict(
  account: string,
  clientOpId: string,
  mode: 'server' | 'override'
): Promise<NoteOfflineOp | null> {
  return enqueueQueued(async () => {
    const ops = await readRawNoteOps(account);
    const target = ops.find(op => op.clientOpId === clientOpId);

    if (mode === 'server') {
      const nextOps = ops.filter(op => op.clientOpId !== clientOpId);
      if (nextOps.length !== ops.length) {
        await writeRawNoteOps(account, nextOps);
      }
      const current = target?.conflictCurrent;
      if (current && typeof current === 'object' && typeof current.id === 'number') {
        const cache = await readRawNotesCache(account);
        const index = cache.findIndex(item => item.id === current.id);
        const nextCache = cache.slice();
        if (index >= 0) nextCache[index] = { ...nextCache[index], ...current };
        else nextCache.push({ ...current });
        await writeRawNotesCache(account, nextCache);
      }
      return null;
    }

    if (!target) return null;
    const resolved: NoteOfflineOp = {
      ...target,
      baseVersion: target.conflictCurrent?.version ?? target.baseVersion ?? 0,
      status: 'pending',
    };
    delete resolved.conflictCurrent;
    delete resolved.conflictAt;
    const nextOps = ops.map(op => (op.clientOpId === clientOpId ? resolved : op));
    await writeRawNoteOps(account, nextOps);
    return resolved;
  });
}

// ---------- 纯函数与查询 ----------

export function buildNoteDisplayList(
  cache: NoteItem[],
  ops: NoteOfflineOp[]
): NoteDisplayItem[] {
  const map = new Map<string, NoteDisplayItem>();
  cache.forEach(item => {
    map.set(String(item.id), { ...item });
  });

  const sortedOps = (Array.isArray(ops) ? ops : [])
    .slice()
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));

  sortedOps.forEach(op => {
    if (op.op !== 'delete') return;
    const id = op.noteId ?? Number(op.entityId);
    if (Number.isFinite(id)) map.delete(String(id));
  });

  sortedOps.forEach(op => {
    if (op.op !== 'update') return;
    const key = String(op.noteId ?? Number(op.entityId));
    const existing = map.get(key);
    if (existing) {
      map.set(key, { ...existing, content: op.content ?? existing.content, syncStatus: op.status });
    }
  });

  const localAdds: NoteDisplayItem[] = sortedOps
    .filter(op => op.op === 'add')
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    .map(op => ({
      id: 0,
      localId: op.entityId,
      content: op.content ?? '',
      create_time: op.createdAt,
      update_time: op.createdAt,
      syncStatus: op.status,
    }));

  return [...localAdds, ...Array.from(map.values())];
}

export function getPendingNoteConflicts(account: string): Promise<NoteConflict[]> {
  return loadNoteOps(account).then(ops =>
    ops
      .filter(op => op.status === 'conflict')
      .map(op => ({
        clientOpId: op.clientOpId,
        op: op.op,
        entityId: op.entityId,
        noteId: op.noteId,
        localContent: op.content,
        current: op.conflictCurrent ?? null,
      }))
  );
}

// ---------- 回放同步 ----------

const normalizeConflictCurrent = (raw: any): NoteItem | null => {
  if (!raw || typeof raw !== 'object') return null;
  const next: Record<string, any> = { ...raw };
  if (next.version !== undefined && next.version !== null && typeof next.version !== 'number') {
    next.version = Number(next.version);
  }
  return next as NoteItem;
};

const unwrapMutationData = (res: any): any => {
  if (res && typeof res.code === 'number') return res.data;
  return res;
};

const isResolvedNon200 = (res: any): boolean =>
  !!res && typeof res.code === 'number' && res.code !== 200 && res.code !== 0;

export async function performNotesSync(
  account: string,
  deps: NoteSyncDeps = defaultDeps
): Promise<NoteSyncResult> {
  const result: NoteSyncResult = {
    syncedAdd: [],
    syncedUpdate: [],
    syncedDelete: [],
    failed: [],
    conflicts: [],
  };

  let ops: NoteOfflineOp[] = [];
  try {
    ops = await loadNoteOps(account);
  } catch (error) {
    console.error('Failed to load note ops for sync', error);
    return result;
  }

  const runnable = ops
    .filter(op => op.status !== 'conflict')
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));

  for (const op of runnable) {
    try {
      if (op.op === 'add') {
        try {
          const res = await deps.addNote(op.content || '');
          if (isResolvedNon200(res) && res.code !== 409) {
            await markNoteOpStatus(account, op.clientOpId, 'failed');
            result.failed.push(op.clientOpId);
            continue;
          }
          if (res && res.code === 409) {
            const current = normalizeConflictCurrent(res.data?.current ?? null);
            await markNoteOpConflict(account, op.clientOpId, current);
            result.conflicts.push({
              clientOpId: op.clientOpId,
              op: 'add',
              entityId: op.entityId,
              noteId: op.noteId,
              localContent: op.content,
              current,
            });
            continue;
          }
          await removeNoteOp(account, op.clientOpId);
          const data = unwrapMutationData(res);
          if (data && typeof data.id === 'number') {
            await upsertCacheItemQueued(account, {
              id: data.id,
              content: op.content ?? '',
              create_time: data.create_time ?? op.createdAt,
              update_time: data.update_time ?? op.createdAt,
              version: data.version ?? 0,
            });
          }
          result.syncedAdd.push(op.entityId);
        } catch (error) {
          if (getApiBusinessErrorCode(error) === 409) {
            const current = normalizeConflictCurrent((error as any)?.data?.current ?? null);
            await markNoteOpConflict(account, op.clientOpId, current);
            result.conflicts.push({
              clientOpId: op.clientOpId,
              op: 'add',
              entityId: op.entityId,
              noteId: op.noteId,
              localContent: op.content,
              current,
            });
          } else {
            await markNoteOpStatus(account, op.clientOpId, 'failed');
            result.failed.push(op.clientOpId);
          }
        }
        continue;
      }

      if (op.op === 'update') {
        const noteId = op.noteId ?? Number(op.entityId);
        try {
          const res = await deps.updateNote(noteId, op.content ?? '', op.baseVersion ?? 0);
          if (res && res.code === 409) {
            const current = normalizeConflictCurrent(res.data?.current ?? null);
            await markNoteOpConflict(account, op.clientOpId, current);
            result.conflicts.push({
              clientOpId: op.clientOpId,
              op: 'update',
              entityId: op.entityId,
              noteId,
              localContent: op.content,
              current,
            });
          } else if (isResolvedNon200(res)) {
            await markNoteOpStatus(account, op.clientOpId, 'failed');
            result.failed.push(op.clientOpId);
          } else {
            await removeNoteOp(account, op.clientOpId);
            await applyUpdateToCacheQueued(account, noteId, op, unwrapMutationData(res));
            result.syncedUpdate.push(noteId);
          }
        } catch (error) {
          if (getApiBusinessErrorCode(error) === 409) {
            const current = normalizeConflictCurrent((error as any)?.data?.current ?? null);
            await markNoteOpConflict(account, op.clientOpId, current);
            result.conflicts.push({
              clientOpId: op.clientOpId,
              op: 'update',
              entityId: op.entityId,
              noteId,
              localContent: op.content,
              current,
            });
          } else {
            await markNoteOpStatus(account, op.clientOpId, 'failed');
            result.failed.push(op.clientOpId);
          }
        }
        continue;
      }

      if (op.op === 'delete') {
        const noteId = op.noteId ?? Number(op.entityId);
        try {
          const res = await deps.deleteNote(noteId, op.baseVersion ?? 0);
          if (res && res.code === 409) {
            const current = normalizeConflictCurrent(res.data?.current ?? null);
            await markNoteOpConflict(account, op.clientOpId, current);
            result.conflicts.push({
              clientOpId: op.clientOpId,
              op: 'delete',
              entityId: op.entityId,
              noteId,
              localContent: op.content,
              current,
            });
          } else if (!isResolvedNon200(res) || res.code === 404) {
            await removeNoteOp(account, op.clientOpId);
            await removeCacheItemQueued(account, noteId);
            result.syncedDelete.push(noteId);
          } else {
            await markNoteOpStatus(account, op.clientOpId, 'failed');
            result.failed.push(op.clientOpId);
          }
        } catch (error) {
          if (getApiBusinessErrorCode(error) === 409) {
            const current = normalizeConflictCurrent((error as any)?.data?.current ?? null);
            await markNoteOpConflict(account, op.clientOpId, current);
            result.conflicts.push({
              clientOpId: op.clientOpId,
              op: 'delete',
              entityId: op.entityId,
              noteId,
              localContent: op.content,
              current,
            });
          } else if (getApiBusinessErrorCode(error) === 404) {
            await removeNoteOp(account, op.clientOpId);
            await removeCacheItemQueued(account, noteId);
            result.syncedDelete.push(noteId);
          } else {
            await markNoteOpStatus(account, op.clientOpId, 'failed');
            result.failed.push(op.clientOpId);
          }
        }
      }
    } catch (error) {
      console.error('Note offline op sync error', op.clientOpId, error);
    }
  }

  return result;
}
