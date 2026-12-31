import request from '../request';
import type { NoteItem } from '../types/note';

interface NoteResponse {
  code?: number;
  msg?: string;
  data?: any;
}

export interface NoteMutationData {
  id?: number;
  version?: number;
  create_time?: number;
  update_time?: number;
}

export async function fetchNotes(): Promise<NoteItem[]> {
  // request 默认对非 200/0 业务码抛 ApiBusinessError，此处同时兼容 resolve 非 200 的情况
  const res: NoteResponse = await request('/api/note/list', { method: 'GET' });
  if (res?.code !== 200) {
    throw new Error(res?.msg || '获取笔记列表失败');
  }
  const rawList = res.data?.list;
  if (!Array.isArray(rawList)) return [];
  // 保持后端 create_time DESC 顺序，仅过滤非法项；缺失 version 时保持 undefined 以兼容旧断言
  return rawList
    .filter(
      (item): item is NoteItem =>
        item !== null &&
        typeof item === 'object' &&
        typeof (item as Record<string, unknown>).id === 'number' &&
        typeof (item as Record<string, unknown>).content === 'string'
    )
    .map(item => {
      const rawVersion = (item as unknown as Record<string, unknown>).version;
      const version =
        rawVersion === undefined
          ? undefined
          : typeof rawVersion === 'number'
            ? rawVersion
            : Number(rawVersion) || 0;
      return { ...item, version };
    });
}

export async function addNote(content: string): Promise<NoteMutationData | undefined> {
  const res: NoteResponse = await request('/api/note/add', {
    method: 'POST',
    body: JSON.stringify({ note: content }),
  });
  if (res?.code !== 200) {
    throw new Error(res?.msg || '添加笔记失败');
  }
  return res.data ?? undefined;
}

export async function deleteNote(
  id: number,
  baseVersion?: number
): Promise<NoteMutationData | undefined> {
  const res: NoteResponse = await request('/api/note/delete', {
    method: 'POST',
    body: JSON.stringify({
      id,
      ...(baseVersion !== undefined ? { base_version: baseVersion } : {}),
    }),
  });
  if (res?.code !== 200) {
    throw new Error(res?.msg || '删除笔记失败');
  }
  return res.data ?? undefined;
}

export async function updateNote(
  id: number,
  content: string,
  baseVersion?: number
): Promise<NoteMutationData | undefined> {
  const res: NoteResponse = await request('/api/note/update', {
    method: 'POST',
    body: JSON.stringify({
      id,
      note: content,
      ...(baseVersion !== undefined ? { base_version: baseVersion } : {}),
    }),
  });
  if (res?.code !== 200) {
    const fallback = res?.code === 404 ? '记录不存在或无权修改' : '更新笔记失败';
    throw new Error(res?.msg || fallback);
  }
  return res.data ?? undefined;
}
