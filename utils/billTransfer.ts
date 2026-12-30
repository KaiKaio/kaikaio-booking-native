import type { ImportResultData, ImportStrategy, TransferField, TransferMapping } from '../types/bill';

export const TRANSFER_FIELDS: TransferField[] = ['type_name', 'amount', 'pay_type', 'date', 'remark'];

export const REQUIRED_TRANSFER_FIELDS: TransferField[] = ['type_name', 'amount', 'pay_type', 'date'];

export const TRANSFER_FIELD_LABELS: Record<TransferField, string> = {
  type_name: '账目名称',
  amount: '金额',
  pay_type: '类型',
  date: '时间',
  remark: '备注',
};

export const IMPORT_STRATEGY_OPTIONS: Array<{ value: ImportStrategy; label: string; description: string }> = [
  { value: 'allow', label: '允许重复', description: '直接导入，不检查重复' },
  { value: 'skip', label: '跳过重复', description: '已存在或文件内重复的行会被跳过' },
  { value: 'overwrite', label: '覆盖已有', description: '覆盖已存在账单或文件内后者覆盖前者' },
];

export function getMissingRequiredFields(mapping: TransferMapping): TransferField[] {
  return REQUIRED_TRANSFER_FIELDS.filter(field => {
    const value = mapping?.[field];
    return typeof value !== 'string' || value.trim().length === 0;
  });
}

export function buildMappingPayload(mapping: TransferMapping): string | undefined {
  const entries = Object.entries(mapping || {}).filter(
    ([, value]) => typeof value === 'string' && value.trim().length > 0
  );
  if (entries.length === 0) return undefined;
  return JSON.stringify(Object.fromEntries(entries));
}

function isValidCalendarDate(text: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return false;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day >= 1 && day <= daysInMonth;
}

export function validateExportRange(
  startText: string,
  endText: string
): { start?: string; end?: string; error?: string } {
  const start = (startText || '').trim();
  const end = (endText || '').trim();
  if (!start && !end) return {};
  if (!start || !end) return { error: '开始日期与结束日期需同时填写' };
  if (!isValidCalendarDate(start) || !isValidCalendarDate(end)) {
    return { error: '日期格式应为 YYYY-MM-DD' };
  }
  if (start > end) return { error: '开始日期不能晚于结束日期' };
  return { start, end };
}

export function parseExportFilename(
  contentDisposition: string | null | undefined,
  fallback: string
): string {
  if (!contentDisposition) return fallback;
  const match = /filename\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(contentDisposition);
  const filename = match?.[1] || match?.[2];
  return filename || fallback;
}

export function formatImportSummary(data: ImportResultData): string {
  let summary = `共 ${data.total} 行：成功导入 ${data.imported} 条`;
  if (data.updated > 0) summary += `，更新 ${data.updated} 条`;
  if (data.skipped > 0) summary += `，跳过 ${data.skipped} 条`;
  if (data.invalid > 0) summary += `，失败 ${data.invalid} 行`;
  return summary;
}

export function getTransferErrorMessage(error: unknown, fallback: string): string {
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' && message.trim().length > 0 ? message : fallback;
}
