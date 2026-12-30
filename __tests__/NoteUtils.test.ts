import { formatNoteTime, getNoteErrorMessage, normalizeNoteContent } from '../utils/note';

describe('笔记纯函数工具（utils/note，issue #57）', () => {
  it('formatNoteTime 将本地毫秒时间戳格式化为 YYYY-MM-DD HH:mm', () => {
    const ts = new Date(2026, 0, 2, 9, 5).getTime();
    expect(formatNoteTime(ts)).toBe('2026-01-02 09:05');

    const ts2 = new Date(2026, 11, 31, 23, 59).getTime();
    expect(formatNoteTime(ts2)).toBe('2026-12-31 23:59');
  });

  it('formatNoteTime 对非法时间返回空串', () => {
    expect(formatNoteTime(NaN)).toBe('');
    expect(formatNoteTime(Infinity)).toBe('');
    expect(formatNoteTime(-Infinity)).toBe('');
  });

  it('normalizeNoteContent 去除首尾空白，纯空白返回空串', () => {
    expect(normalizeNoteContent('  你好笔记\n  ')).toBe('你好笔记');
    expect(normalizeNoteContent('   ')).toBe('');
    expect(normalizeNoteContent('')).toBe('');
  });

  it('getNoteErrorMessage 优先取 Error.message，为空时回退 fallback', () => {
    expect(getNoteErrorMessage(new Error('后端错误'), '兜底文案')).toBe('后端错误');
    expect(getNoteErrorMessage(new Error(''), '兜底文案')).toBe('兜底文案');
    expect(getNoteErrorMessage(new Error('   '), '兜底文案')).toBe('兜底文案');
    expect(getNoteErrorMessage('非 Error', '兜底文案')).toBe('兜底文案');
    expect(getNoteErrorMessage(undefined, '兜底文案')).toBe('兜底文案');
  });
});
