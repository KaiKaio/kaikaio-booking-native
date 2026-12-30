import {
  IMPORT_STRATEGY_OPTIONS,
  REQUIRED_TRANSFER_FIELDS,
  TRANSFER_FIELD_LABELS,
  TRANSFER_FIELDS,
  buildMappingPayload,
  formatImportSummary,
  getMissingRequiredFields,
  getTransferErrorMessage,
  parseExportFilename,
  validateExportRange,
} from '../utils/billTransfer';
import type { ImportResultData } from '../types/bill';

describe('billTransfer 纯函数（issue #55）', () => {
  it('常量与字段标签、策略选项符合契约', () => {
    expect(TRANSFER_FIELDS).toEqual(['type_name', 'amount', 'pay_type', 'date', 'remark']);
    expect(REQUIRED_TRANSFER_FIELDS).toEqual(['type_name', 'amount', 'pay_type', 'date']);
    expect(TRANSFER_FIELD_LABELS).toEqual({
      type_name: '账目名称',
      amount: '金额',
      pay_type: '类型',
      date: '时间',
      remark: '备注',
    });
    expect(IMPORT_STRATEGY_OPTIONS.map(item => item.value)).toEqual(['allow', 'skip', 'overwrite']);
  });

  describe('getMissingRequiredFields', () => {
    it('按 REQUIRED_TRANSFER_FIELDS 顺序返回空值或缺失的必填字段', () => {
      expect(getMissingRequiredFields({})).toEqual(['type_name', 'amount', 'pay_type', 'date']);
      expect(
        getMissingRequiredFields({ type_name: '分类', amount: '', pay_type: '收支', date: undefined, remark: '备注' })
      ).toEqual(['amount', 'date']);
    });

    it('全部必填已映射时返回空数组（备注非必填）', () => {
      expect(
        getMissingRequiredFields({ type_name: '分类', amount: '金额', pay_type: '类型', date: '日期' })
      ).toEqual([]);
    });
  });

  describe('buildMappingPayload', () => {
    it('仅保留非空映射值并序列化为 JSON', () => {
      const payload = buildMappingPayload({ type_name: '分类', amount: '', date: undefined, remark: '备注' });
      expect(payload).toBe(JSON.stringify({ type_name: '分类', remark: '备注' }));
    });

    it('无有效映射时返回 undefined', () => {
      expect(buildMappingPayload({})).toBeUndefined();
      expect(buildMappingPayload({ type_name: '', amount: '' })).toBeUndefined();
    });
  });

  describe('validateExportRange', () => {
    it('起止都为空时返回空对象', () => {
      expect(validateExportRange('', '   ')).toEqual({});
    });

    it('只填一个日期时报需同时填写', () => {
      expect(validateExportRange('2026-01-01', '  ')).toEqual({ error: '开始日期与结束日期需同时填写' });
      expect(validateExportRange('', '2026-01-31')).toEqual({ error: '开始日期与结束日期需同时填写' });
    });

    it('非 YYYY-MM-DD 格式时报日期格式错误', () => {
      expect(validateExportRange('2026/01/01', '2026-01-31')).toEqual({ error: '日期格式应为 YYYY-MM-DD' });
      expect(validateExportRange('2026-1-1', '2026-01-31')).toEqual({ error: '日期格式应为 YYYY-MM-DD' });
    });

    it('非真实日历日期（如 2026-02-30）时报日期格式错误', () => {
      expect(validateExportRange('2026-02-30', '2026-03-01')).toEqual({ error: '日期格式应为 YYYY-MM-DD' });
      expect(validateExportRange('2026-01-01', '2026-02-29')).toEqual({ error: '日期格式应为 YYYY-MM-DD' });
      expect(validateExportRange('2024-02-29', '2024-03-01')).toEqual({ start: '2024-02-29', end: '2024-03-01' });
    });

    it('开始日期晚于结束日期时报顺序错误', () => {
      expect(validateExportRange('2026-03-02', '2026-03-01')).toEqual({ error: '开始日期不能晚于结束日期' });
    });

    it('合法范围去首尾空格后返回 start/end', () => {
      expect(validateExportRange(' 2026-02-01 ', ' 2026-02-28 ')).toEqual({
        start: '2026-02-01',
        end: '2026-02-28',
      });
    });
  });

  describe('parseExportFilename', () => {
    it('解析双引号 filename', () => {
      expect(parseExportFilename('attachment; filename="bills-2026.csv"', 'fallback.csv')).toBe('bills-2026.csv');
    });

    it('解析无引号 filename 及大小写混合 header', () => {
      expect(parseExportFilename('attachment; filename=bills-a.xlsx', 'fallback.csv')).toBe('bills-a.xlsx');
      expect(parseExportFilename('attachment; Filename="my bills.csv"; size=10', 'fallback.csv')).toBe('my bills.csv');
    });

    it('缺失或解析不到时返回 fallback', () => {
      expect(parseExportFilename(null, 'fallback.csv')).toBe('fallback.csv');
      expect(parseExportFilename(undefined, 'fallback.csv')).toBe('fallback.csv');
      expect(parseExportFilename('attachment', 'fallback.csv')).toBe('fallback.csv');
    });
  });

  describe('formatImportSummary', () => {
    const base: ImportResultData = {
      total: 10,
      imported: 8,
      invalid: 0,
      skipped: 0,
      updated: 0,
      strategy: 'allow',
      book_id: 0,
      mapping: {},
      errors: [],
      conflicts: [],
    };

    it('0 项不追加后缀', () => {
      expect(formatImportSummary(base)).toBe('共 10 行：成功导入 8 条');
    });

    it('按需追加更新、跳过与失败行数', () => {
      expect(formatImportSummary({ ...base, imported: 5, updated: 2, skipped: 1, invalid: 2 })).toBe(
        '共 10 行：成功导入 5 条，更新 2 条，跳过 1 条，失败 2 行'
      );
      expect(formatImportSummary({ ...base, updated: 0, skipped: 3 })).toBe('共 10 行：成功导入 8 条，跳过 3 条');
    });
  });

  it('getTransferErrorMessage 优先取非空 error.message，否则 fallback', () => {
    expect(getTransferErrorMessage(new Error('后端错误'), '兜底')).toBe('后端错误');
    expect(getTransferErrorMessage(new Error(''), '兜底')).toBe('兜底');
    expect(getTransferErrorMessage('plain', '兜底')).toBe('兜底');
  });
});
