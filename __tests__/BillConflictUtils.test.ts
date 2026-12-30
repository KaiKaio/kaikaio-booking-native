import { ApiBusinessError } from '../request';
import {
  buildBillConflictMessage,
  extractConflictCurrent,
  formatBillSnapshot,
  formatLocalOpSummary,
  normalizeConflictCurrent,
} from '../utils/billConflict';

describe('BillConflict: normalizeConflictCurrent', () => {
  it('update/restore/moveBook 的 409 形状取 data.current', () => {
    expect(normalizeConflictCurrent({ current: { id: 1, version: 2 } })).toEqual({
      id: 1,
      version: 2,
    });
  });

  it('delete 墓碑摘要形状（自身含 id/version）直接返回 raw', () => {
    const tombstone = { id: 9, version: 2, deleted_at: '2026-12-30 10:00:00' };
    expect(normalizeConflictCurrent(tombstone)).toBe(tombstone);
    expect(normalizeConflictCurrent({ version: 3 })).toEqual({ version: 3 });
  });

  it('空值/无关对象返回 null', () => {
    expect(normalizeConflictCurrent(null)).toBeNull();
    expect(normalizeConflictCurrent(undefined)).toBeNull();
    expect(normalizeConflictCurrent('x')).toBeNull();
    expect(normalizeConflictCurrent({})).toBeNull();
    expect(normalizeConflictCurrent({ foo: 'bar' })).toBeNull();
    expect(normalizeConflictCurrent({ current: null })).toBeNull();
  });
});

describe('BillConflict: extractConflictCurrent', () => {
  it('从 ApiBusinessError.data 提取 current', () => {
    const error = new ApiBusinessError(409, 'x', { current: { id: 1, version: 2 } });
    expect(extractConflictCurrent(error)).toEqual({ id: 1, version: 2 });
  });

  it('非对象或缺少 data 返回 null', () => {
    expect(extractConflictCurrent(null)).toBeNull();
    expect(extractConflictCurrent('err')).toBeNull();
    expect(extractConflictCurrent(new Error('普通错误'))).toBeNull();
  });
});

describe('BillConflict: formatBillSnapshot', () => {
  it('普通账单输出可读快照', () => {
    expect(
      formatBillSnapshot({
        type_name: '餐饮',
        pay_type: 1,
        amount: 25.5,
        date: '2026-12-20 12:00:00',
        version: 2,
        remark: '午饭',
      })
    ).toBe('餐饮 支出 ¥25.50 2026-12-20 v2 · 午饭');

    expect(
      formatBillSnapshot({
        type_name: '工资',
        pay_type: 2,
        amount: 300,
        date: '2026-12-18 12:00:00',
        version: 1,
      })
    ).toBe('工资 收入 ¥300.00 2026-12-18 v1');
  });

  it('墓碑输出已被删除提示', () => {
    expect(
      formatBillSnapshot({ id: 9, version: 2, deleted_at: '2026-12-30 10:00:00' })
    ).toBe('已被删除的账单（v2）');
  });

  it('仅有 id/version 或空数据', () => {
    expect(formatBillSnapshot({ id: 9, version: 1 })).toBe('账单 #9（v1）');
    expect(formatBillSnapshot(null)).toBe('（无数据）');
    expect(formatBillSnapshot({})).toBe('（无数据）');
  });
});

describe('BillConflict: formatLocalOpSummary', () => {
  it('离线 op payload 转为快照串', () => {
    expect(
      formatLocalOpSummary({
        type_name: '餐饮',
        pay_type: 1,
        amount: 25.5,
        date: new Date(2026, 11, 20, 12, 0, 0).getTime(),
        remark: '午饭',
      })
    ).toBe('餐饮 支出 ¥25.50 2026-12-20 · 午饭');
  });

  it('字符串日期同样格式化，空 payload 返回空串', () => {
    expect(
      formatLocalOpSummary({
        type_name: '交通',
        pay_type: 2,
        amount: 12,
        date: '2026-12-21 08:00:00' as any,
      })
    ).toBe('交通 收入 ¥12.00 2026-12-21');
    expect(formatLocalOpSummary(undefined)).toBe('');
    expect(formatLocalOpSummary({})).toBe('');
  });
});

describe('BillConflict: buildBillConflictMessage', () => {
  it('包含本机操作、服务端最新与两按钮说明', () => {
    const message = buildBillConflictMessage({
      actionLabel: '修改账单',
      localSummary: '餐饮 支出 ¥25.50 2026-12-20',
      current: { id: 1, version: 2, type_name: '餐饮', pay_type: 1, amount: 30 },
    });

    expect(message).toContain('其他设备已修改该账单');
    expect(message).toContain('本机操作：修改账单（餐饮 支出 ¥25.50 2026-12-20）');
    expect(message).toContain('服务端最新：');
    expect(message).toContain('用服务端版本');
    expect(message).toContain('覆盖重试');
  });
});
