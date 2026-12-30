/** 将毫秒时间戳格式化为本地时间 YYYY-MM-DD HH:mm，非法时间返回空串 */
export function formatNoteTime(ts: number): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return '';
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

/** 去除首尾空白，供空值校验与提交前归一化使用 */
export function normalizeNoteContent(text: string): string {
  return text.trim();
}

/** 从异常中取可读错误文案，为空时回退到兜底文案 */
export function getNoteErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  return fallback;
}
