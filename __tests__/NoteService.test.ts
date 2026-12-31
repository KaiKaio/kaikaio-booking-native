jest.mock('../request', () => ({
  __esModule: true,
  default: jest.fn(),
}));

import request from '../request';
import { addNote, deleteNote, fetchNotes, updateNote } from '../services/note';
import type { NoteItem } from '../types/note';

const mockRequest = request as jest.Mock;

const NOTE_1: NoteItem = {
  id: 1,
  content: '第一条笔记',
  create_time: 1767000000000,
  update_time: 1767000001000,
};
const NOTE_2: NoteItem = {
  id: 2,
  content: '第二条笔记',
  create_time: 1767000002000,
  update_time: 1767000003000,
};

describe('笔记接口（services/note，issue #57）', () => {
  beforeEach(() => {
    mockRequest.mockReset();
    mockRequest.mockResolvedValue({ code: 200, msg: 'ok', data: null });
  });

  it('fetchNotes 正常解析 list 并保持后端返回顺序不重排', async () => {
    // 后端返回顺序为 [NOTE_2, NOTE_1]（create_time DESC），前端不得重排
    mockRequest.mockResolvedValueOnce({
      code: 200,
      msg: 'ok',
      data: { list: [NOTE_2, NOTE_1] },
    });

    const list = await fetchNotes();

    expect(mockRequest).toHaveBeenCalledWith('/api/note/list', { method: 'GET' });
    expect(list).toEqual([NOTE_2, NOTE_1]);
  });

  it('fetchNotes 在 data.list 为 null 或非数组时返回 []', async () => {
    mockRequest.mockResolvedValueOnce({ code: 200, data: { list: null } });
    await expect(fetchNotes()).resolves.toEqual([]);

    mockRequest.mockResolvedValueOnce({ code: 200, data: { list: 'bad' } });
    await expect(fetchNotes()).resolves.toEqual([]);

    mockRequest.mockResolvedValueOnce({ code: 200, data: null });
    await expect(fetchNotes()).resolves.toEqual([]);
  });

  it('fetchNotes 过滤 id 非 number 或 content 非 string 的非法项', async () => {
    mockRequest.mockResolvedValueOnce({
      code: 200,
      data: {
        list: [
          NOTE_1,
          null,
          { id: '3', content: 'id 是字符串', create_time: 1, update_time: 1 },
          { id: 4, content: 123, create_time: 1, update_time: 1 },
          { id: 5, create_time: 1, update_time: 1 },
          NOTE_2,
        ],
      },
    });

    await expect(fetchNotes()).resolves.toEqual([NOTE_1, NOTE_2]);
  });

  it('fetchNotes 非 200 抛出带 msg 的 Error，request 拒绝时不吞错', async () => {
    mockRequest.mockResolvedValueOnce({ code: 500, msg: '系统错误' });
    await expect(fetchNotes()).rejects.toThrow('系统错误');

    mockRequest.mockResolvedValueOnce({ code: 500, msg: '' });
    await expect(fetchNotes()).rejects.toThrow('获取笔记列表失败');

    mockRequest.mockRejectedValueOnce(new Error('系统错误'));
    await expect(fetchNotes()).rejects.toThrow('系统错误');
  });

  it('addNote 以 { note } 字段 POST /api/note/add，成功返回 void', async () => {
    const result = await addNote('买牛奶');
    expect(result).toBeUndefined();

    const [url, options] = mockRequest.mock.calls[0];
    expect(url).toBe('/api/note/add');
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toEqual({ note: '买牛奶' });
    expect(JSON.parse(options.body)).not.toHaveProperty('content');
  });

  it('addNote 返回非 200 时抛错（带 msg）', async () => {
    mockRequest.mockResolvedValueOnce({ code: 500, msg: '系统错误' });
    await expect(addNote('x')).rejects.toThrow('系统错误');

    mockRequest.mockResolvedValueOnce({ code: 400 });
    await expect(addNote('x')).rejects.toThrow('添加笔记失败');
  });

  it('updateNote body 为 { id, note }，404 抛出带指定文案的 Error', async () => {
    await expect(updateNote(8, '修改后的内容')).resolves.toBeUndefined();
    expect(mockRequest).toHaveBeenCalledWith('/api/note/update', {
      method: 'POST',
      body: JSON.stringify({ id: 8, note: '修改后的内容' }),
    });
    expect(JSON.parse(mockRequest.mock.calls[0][1].body)).not.toHaveProperty('content');

    mockRequest.mockResolvedValueOnce({ code: 404, msg: '记录不存在或无权修改' });
    await expect(updateNote(8, '新内容')).rejects.toThrow('记录不存在或无权修改');

    mockRequest.mockResolvedValueOnce({ code: 404 });
    await expect(updateNote(8, '新内容')).rejects.toThrow('记录不存在或无权修改');

    mockRequest.mockRejectedValueOnce(new Error('记录不存在或无权修改'));
    await expect(updateNote(8, '新内容')).rejects.toThrow('记录不存在或无权修改');
  });

  it('deleteNote body 为 { id }，非 200 抛错', async () => {
    await expect(deleteNote(12)).resolves.toBeUndefined();
    expect(mockRequest).toHaveBeenCalledWith('/api/note/delete', {
      method: 'POST',
      body: JSON.stringify({ id: 12 }),
    });

    mockRequest.mockResolvedValueOnce({ code: 404, msg: '记录不存在' });
    await expect(deleteNote(12)).rejects.toThrow('记录不存在');
  });

  it('updateNote 传 baseVersion 时 body 带 base_version，并返回 res.data', async () => {
    const mutationData = { id: 8, version: 4, update_time: 123 };
    mockRequest.mockResolvedValueOnce({ code: 200, data: mutationData });

    const result = await updateNote(8, 'x', 3);

    expect(result).toEqual(mutationData);
    expect(mockRequest).toHaveBeenCalledWith('/api/note/update', {
      method: 'POST',
      body: JSON.stringify({ id: 8, note: 'x', base_version: 3 }),
    });
  });

  it('deleteNote 传 baseVersion 时 body 带 base_version', async () => {
    mockRequest.mockResolvedValueOnce({ code: 200, data: { id: 12, version: 6 } });

    await deleteNote(12, 5);

    expect(mockRequest).toHaveBeenCalledWith('/api/note/delete', {
      method: 'POST',
      body: JSON.stringify({ id: 12, base_version: 5 }),
    });
  });

  it('addNote 成功返回 res.data', async () => {
    const data = { id: 9, version: 0, create_time: 1, update_time: 1 };
    mockRequest.mockResolvedValueOnce({ code: 200, data });

    await expect(addNote('新笔记')).resolves.toEqual(data);
  });

  it('fetchNotes 各项带 version：数字 2 保持 2，缺失或非法归为 0/undefined', async () => {
    mockRequest.mockResolvedValueOnce({
      code: 200,
      data: {
        list: [
          { ...NOTE_1, version: 2 },
          NOTE_2,
          { ...NOTE_1, id: 3, version: '5' },
        ],
      },
    });

    const list = await fetchNotes();
    expect(list[0].version).toBe(2);
    expect(list[1].version ?? 0).toBe(0);
    expect(list[2].version).toBe(5);
  });
});
