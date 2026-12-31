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

const summarizeNoteContent = (text: unknown): string => {
  if (typeof text !== 'string' || !text) return '';
  return text.length > 30 ? `${text.slice(0, 30)}…` : text;
};

/** 笔记 409 冲突提示文案（参照 billConflict.buildBillConflictMessage 口径） */
export const buildNoteConflictMessage = (params: {
  actionLabel: string;
  localContent?: string;
  current: any;
}): string => {
  const { actionLabel, localContent, current } = params;
  const localSummary = summarizeNoteContent(localContent);
  const localLine = localSummary
    ? `本机操作：${actionLabel}（${localSummary}）`
    : `本机操作：${actionLabel}`;

  let serverLine = '服务端最新：（无数据）';
  if (current && typeof current === 'object') {
    const contentSummary = summarizeNoteContent(current.content);
    const versionLabel =
      current.version !== undefined && current.version !== null && current.version !== ''
        ? `（v${current.version}）`
        : '';
    serverLine = `服务端最新：${contentSummary}${versionLabel}`;
  }

  return [
    '其他设备已修改该笔记，版本已变化。',
    localLine,
    serverLine,
    '「用服务端版本」将放弃本机改动；「覆盖重试」会以服务端最新版本重新提交本机操作。',
  ].join('\n');
};
