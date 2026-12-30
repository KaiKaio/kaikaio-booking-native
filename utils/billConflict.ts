import { formatBillDate } from './billListUtils';
import type { OfflineOpLogPayload } from './offlineOpLog';

const isObject = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** 从 409 响应的 data 中提取服务端最新账单（或墓碑摘要） */
export const normalizeConflictCurrent = (raw: any): any | null => {
  if (!isObject(raw)) return null;
  if (isObject(raw.current)) return raw.current;
  if (
    Object.prototype.hasOwnProperty.call(raw, 'id') ||
    Object.prototype.hasOwnProperty.call(raw, 'version')
  ) {
    return raw;
  }
  return null;
};

/** 从任意抛错中提取 409 冲突的 current */
export const extractConflictCurrent = (error: unknown): any | null => {
  if (!isObject(error)) return null;
  return normalizeConflictCurrent((error as any).data);
};

const formatPayTypeLabel = (payType: unknown): string => {
  if (payType === undefined || payType === null || payType === '') return '';
  return Number(payType) === 2 ? '收入' : '支出';
};

const formatAmount = (amount: unknown): string => {
  if (amount === undefined || amount === null || amount === '') return '';
  const num = Number(amount);
  if (!Number.isFinite(num)) return '';
  return `¥${Math.abs(num).toFixed(2)}`;
};

const formatDateLabel = (date: unknown): string => {
  if (date === undefined || date === null || date === '') return '';
  return formatBillDate(String(date));
};

const formatVersionLabel = (version: unknown): string => {
  if (typeof version !== 'number' || !Number.isFinite(version)) return '';
  return `v${version}`;
};

/** 可读账单快照：`类型 方向 ¥金额 日期 vN · 备注`（缺失字段跳过） */
export const formatBillSnapshot = (bill: any): string => {
  if (!isObject(bill)) return '（无数据）';

  const typeLabel =
    typeof bill.type_name === 'string' && bill.type_name
      ? bill.type_name
      : typeof bill.type === 'string' && bill.type
        ? bill.type
        : '';

  if (typeLabel) {
    const parts = [
      typeLabel,
      formatPayTypeLabel(bill.pay_type),
      formatAmount(bill.amount),
      formatDateLabel(bill.date),
      formatVersionLabel(bill.version),
    ].filter(Boolean);
    const base = parts.join(' ');
    const remark = typeof bill.remark === 'string' && bill.remark ? ` · ${bill.remark}` : '';
    return `${base}${remark}`;
  }

  if (bill.deleted_at) {
    const versionLabel = formatVersionLabel(bill.version);
    return versionLabel ? `已被删除的账单（${versionLabel}）` : '已被删除的账单';
  }

  const hasId = bill.id !== undefined && bill.id !== null && bill.id !== '';
  const versionLabel = formatVersionLabel(bill.version);
  if (hasId || versionLabel) {
    const parts = [
      hasId ? `账单 #${bill.id}` : '账单',
      versionLabel ? `（${versionLabel}）` : '',
    ].filter(Boolean);
    return parts.join('');
  }

  return '（无数据）';
};

/** 离线 op payload → 快照串 */
export const formatLocalOpSummary = (payload?: OfflineOpLogPayload): string => {
  if (!payload || !isObject(payload)) return '';
  const parts = [
    payload.type_name || '',
    formatPayTypeLabel(payload.pay_type),
    formatAmount(payload.amount),
    formatDateLabel(payload.date),
  ].filter(Boolean);
  const remark = payload.remark ? ` · ${payload.remark}` : '';
  return parts.length > 0 ? `${parts.join(' ')}${remark}` : '';
};

export const buildBillConflictMessage = (params: {
  actionLabel: string;
  localSummary?: string;
  current: any;
}): string => {
  const { actionLabel, localSummary, current } = params;
  const localLine = localSummary
    ? `本机操作：${actionLabel}（${localSummary}）`
    : `本机操作：${actionLabel}`;
  return [
    '其他设备已修改该账单，版本已变化。',
    localLine,
    `服务端最新：${formatBillSnapshot(current)}`,
    '「用服务端版本」将放弃本机改动；「覆盖重试」会以服务端最新版本重新提交本机操作。',
  ].join('\n');
};
