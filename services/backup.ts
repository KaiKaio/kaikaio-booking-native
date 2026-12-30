import request from '../request';
import type { BackupPayload, RestoreStrategy, RestoreSummary } from '../types/backup';

export async function exportBackup(): Promise<BackupPayload> {
  const res = await request('/api/backup/export', { method: 'GET', timeout: 60000 });
  if (res?.code !== 200 || !res.data || typeof res.data !== 'object') {
    throw new Error(res?.msg || '导出备份失败');
  }
  return res.data;
}

export async function restoreBackup(
  payload: BackupPayload,
  strategy: RestoreStrategy
): Promise<RestoreSummary> {
  const res = await request(`/api/backup/restore?strategy=${encodeURIComponent(strategy)}`, {
    method: 'POST',
    body: JSON.stringify(payload),
    timeout: 180000,
  });
  if (res?.code !== 200 || !res.data) {
    throw new Error(res?.msg || '恢复失败');
  }
  return res.data;
}
