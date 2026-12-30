import type {
  BackupPayload,
  RestoreCounts,
  RestoreStrategy,
  RestoreSummary,
} from '../types/backup';

export const BACKUP_FORMAT = 'kaikaio-booking-backup';
export const BACKUP_VERSION = 1;

export const RESTORE_STRATEGY_OPTIONS: Array<{
  value: RestoreStrategy;
  label: string;
  description: string;
}> = [
  {
    value: 'skip',
    label: '跳过已有',
    description: '已存在的账单、预算、配置保持不动，只补写缺失的记录',
  },
  {
    value: 'overwrite',
    label: '覆盖已有',
    description: '用备份内容覆盖已存在的账单、预算、配置',
  },
];

function padZero(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

export function buildBackupFilename(now: Date = new Date()): string {
  const datePart = `${now.getFullYear()}${padZero(now.getMonth() + 1)}${padZero(now.getDate())}`;
  const timePart = `${padZero(now.getHours())}${padZero(now.getMinutes())}${padZero(now.getSeconds())}`;
  return `kaikaio-backup-${datePart}-${timePart}.json`;
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseBackupFile(text: string): {
  payload: BackupPayload | null;
  error: string | null;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { payload: null, error: '文件不是有效的 JSON 备份文件' };
  }
  if (!isPlainObject(parsed)) {
    return { payload: null, error: '文件不是有效的 JSON 备份文件' };
  }
  if (parsed.format !== BACKUP_FORMAT) {
    return { payload: null, error: '不是有效的凯卡备份文件' };
  }
  if (parsed.version !== BACKUP_VERSION) {
    return { payload: null, error: '不支持的备份版本' };
  }
  if (!isPlainObject(parsed.data)) {
    return { payload: null, error: '备份内容缺失' };
  }
  return { payload: parsed as BackupPayload, error: null };
}

function countArray(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

export function describeBackupSummary(payload: BackupPayload): string {
  const data = payload.data || {};
  return [
    `账本 ${countArray(data.books)} 个`,
    `分类 ${countArray(data.types)} 个`,
    `账单 ${countArray(data.bills)} 条`,
    `预算 ${countArray(data.budgets)} 条`,
    `月度预算 ${countArray(data.budget_monthly)} 条`,
    `配置同步 ${countArray(data.config_sync)} 条`,
  ].join(' · ');
}

function formatCounts(label: string, counts: RestoreCounts): string {
  return `${label}：恢复 ${counts?.restored ?? 0}、更新 ${counts?.updated ?? 0}、跳过 ${counts?.skipped ?? 0}、无效 ${counts?.invalid ?? 0}`;
}

export function formatRestoreSummary(summary: RestoreSummary): string[] {
  const lines: string[] = [];
  lines.push(
    `账本新增 ${summary.books?.created ?? 0} 个，分类新增 ${summary.types?.created ?? 0} 个`
  );
  const bills = summary.bills;
  lines.push(
    `账单 共 ${bills?.total ?? 0} 条：恢复 ${bills?.restored ?? 0}、更新 ${bills?.updated ?? 0}、跳过 ${bills?.skipped ?? 0}、无效 ${bills?.invalid ?? 0}`
  );
  lines.push(formatCounts('预算', summary.budgets));
  lines.push(formatCounts('月度预算', summary.budget_monthly));
  lines.push(formatCounts('配置同步', summary.config_sync));

  const errorCount = summary.errorCount ?? 0;
  const errors = Array.isArray(summary.errors) ? summary.errors : [];
  if (errorCount > 0) {
    errors.slice(0, 5).forEach(item => {
      lines.push(`${item.section} 第 ${item.index + 1} 项：${item.reason}`);
    });
    lines.push(`共 ${errorCount} 项错误`);
  }
  return lines;
}

export function getBackupErrorMessage(error: unknown, fallback: string): string {
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' && message.trim().length > 0 ? message : fallback;
}
