import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  RESTORE_STRATEGY_OPTIONS,
  buildBackupFilename,
  describeBackupSummary,
  formatRestoreSummary,
  getBackupErrorMessage,
  parseBackupFile,
} from '../utils/backup';
import type { BackupPayload, RestoreSummary } from '../types/backup';

const VALID_PAYLOAD: BackupPayload = {
  format: 'kaikaio-booking-backup',
  version: 1,
  exportedAt: '2026-12-30 15:03:52',
  data: {
    books: [{ name: '家庭账本' }],
    types: [{ name: '餐饮', type: 1, icon: 'food' }],
    bills: [
      {
        book_name: '家庭账本',
        date: '2026-12-01',
        amount: 25.5,
        pay_type: 1,
        type_name: '餐饮',
        remark: '午饭',
      },
    ],
    budgets: [{ book_name: '家庭账本', scope: 'month', category_name: '餐饮', amount: 1000 }],
    budget_monthly: [
      {
        book_name: '家庭账本',
        month: '2026-12',
        scope: 'month',
        category_name: '餐饮',
        amount: 1000,
      },
    ],
    config_sync: [{ type: 'setting', config_id: 'theme', payload: {}, deleted: false }],
  },
};

function buildSummary(overrides: Partial<RestoreSummary> = {}): RestoreSummary {
  return {
    books: { created: 2 },
    types: { created: 3 },
    bills: { total: 120, restored: 100, updated: 10, skipped: 8, invalid: 2 },
    budgets: { restored: 2, updated: 1, skipped: 0, invalid: 0 },
    budget_monthly: { restored: 10, updated: 2, skipped: 0, invalid: 0 },
    config_sync: { restored: 3, updated: 0, skipped: 0, invalid: 0 },
    errors: [],
    errorCount: 0,
    ...overrides,
  };
}

describe('backup 纯函数（issue #56）', () => {
  it('常量与策略选项符合契约', () => {
    expect(BACKUP_FORMAT).toBe('kaikaio-booking-backup');
    expect(BACKUP_VERSION).toBe(1);
    expect(RESTORE_STRATEGY_OPTIONS).toEqual([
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
    ]);
  });

  describe('buildBackupFilename', () => {
    it('按本地时间生成并补零', () => {
      expect(buildBackupFilename(new Date(2026, 11, 30, 15, 3, 52))).toBe(
        'kaikaio-backup-20261230-150352.json'
      );
      expect(buildBackupFilename(new Date(2026, 0, 5, 4, 6, 7))).toBe(
        'kaikaio-backup-20260105-040607.json'
      );
    });

    it('默认使用当前时间，格式匹配', () => {
      expect(buildBackupFilename()).toMatch(/^kaikaio-backup-\d{8}-\d{6}\.json$/);
    });
  });

  describe('parseBackupFile', () => {
    it('非法 JSON、空内容与非对象返回 JSON 错误', () => {
      expect(parseBackupFile('not json')).toEqual({
        payload: null,
        error: '文件不是有效的 JSON 备份文件',
      });
      expect(parseBackupFile('')).toEqual({
        payload: null,
        error: '文件不是有效的 JSON 备份文件',
      });
      expect(parseBackupFile('[]')).toEqual({
        payload: null,
        error: '文件不是有效的 JSON 备份文件',
      });
      expect(parseBackupFile('null')).toEqual({
        payload: null,
        error: '文件不是有效的 JSON 备份文件',
      });
      expect(parseBackupFile('"text"')).toEqual({
        payload: null,
        error: '文件不是有效的 JSON 备份文件',
      });
    });

    it('format 错误返回指定文案', () => {
      expect(
        parseBackupFile(JSON.stringify({ format: 'other', version: 1, data: {} }))
      ).toEqual({ payload: null, error: '不是有效的凯卡备份文件' });
    });

    it('version 错误返回指定文案', () => {
      expect(
        parseBackupFile(JSON.stringify({ format: BACKUP_FORMAT, version: 2, data: {} }))
      ).toEqual({ payload: null, error: '不支持的备份版本' });
    });

    it('data 缺失或非普通对象返回内容缺失', () => {
      expect(parseBackupFile(JSON.stringify({ format: BACKUP_FORMAT, version: 1 }))).toEqual({
        payload: null,
        error: '备份内容缺失',
      });
      expect(
        parseBackupFile(JSON.stringify({ format: BACKUP_FORMAT, version: 1, data: null }))
      ).toEqual({ payload: null, error: '备份内容缺失' });
      expect(
        parseBackupFile(JSON.stringify({ format: BACKUP_FORMAT, version: 1, data: [] }))
      ).toEqual({ payload: null, error: '备份内容缺失' });
    });

    it('合法备份返回 payload', () => {
      const result = parseBackupFile(JSON.stringify(VALID_PAYLOAD));
      expect(result.error).toBeNull();
      expect(result.payload).toEqual(VALID_PAYLOAD);
    });
  });

  describe('describeBackupSummary', () => {
    it('拼接各模块数组数量', () => {
      expect(describeBackupSummary(VALID_PAYLOAD)).toBe(
        '账本 1 个 · 分类 1 个 · 账单 1 条 · 预算 1 条 · 月度预算 1 条 · 配置同步 1 条'
      );
    });

    it('缺失或非数组字段按 0 处理', () => {
      const payload: BackupPayload = {
        format: BACKUP_FORMAT,
        version: 1,
        data: { bills: [VALID_PAYLOAD.data.bills![0]] },
      };
      expect(describeBackupSummary(payload)).toBe(
        '账本 0 个 · 分类 0 个 · 账单 1 条 · 预算 0 条 · 月度预算 0 条 · 配置同步 0 条'
      );
      const empty = {
        format: BACKUP_FORMAT,
        version: 1,
        data: { books: undefined, types: null as any },
      } as unknown as BackupPayload;
      expect(describeBackupSummary(empty)).toBe(
        '账本 0 个 · 分类 0 个 · 账单 0 条 · 预算 0 条 · 月度预算 0 条 · 配置同步 0 条'
      );
    });
  });

  describe('formatRestoreSummary', () => {
    it('输出各模块汇总行', () => {
      expect(formatRestoreSummary(buildSummary())).toEqual([
        '账本新增 2 个，分类新增 3 个',
        '账单 共 120 条：恢复 100、更新 10、跳过 8、无效 2',
        '预算：恢复 2、更新 1、跳过 0、无效 0',
        '月度预算：恢复 10、更新 2、跳过 0、无效 0',
        '配置同步：恢复 3、更新 0、跳过 0、无效 0',
      ]);
    });

    it('错误行最多 5 条并附加总数，errorCount 为 0 不追加', () => {
      const errors = Array.from({ length: 7 }, (_, index) => ({
        section: 'bills',
        index,
        reason: `原因${index}`,
      }));
      const lines = formatRestoreSummary(buildSummary({ errors, errorCount: 7 }));
      expect(lines).toHaveLength(11);
      expect(lines.slice(5)).toEqual([
        'bills 第 1 项：原因0',
        'bills 第 2 项：原因1',
        'bills 第 3 项：原因2',
        'bills 第 4 项：原因3',
        'bills 第 5 项：原因4',
        '共 7 项错误',
      ]);

      const withErrorsButZeroCount = formatRestoreSummary(
        buildSummary({ errors: [{ section: 'bills', index: 0, reason: 'x' }], errorCount: 0 })
      );
      expect(withErrorsButZeroCount).toHaveLength(5);
    });
  });

  describe('getBackupErrorMessage', () => {
    it('优先取非空 error.message，否则 fallback', () => {
      expect(getBackupErrorMessage(new Error('导出异常'), '兜底')).toBe('导出异常');
      expect(getBackupErrorMessage(new Error(''), '兜底')).toBe('兜底');
      expect(getBackupErrorMessage(new Error('   '), '兜底')).toBe('兜底');
      expect(getBackupErrorMessage('plain', '兜底')).toBe('兜底');
      expect(getBackupErrorMessage(null, '兜底')).toBe('兜底');
    });
  });
});
