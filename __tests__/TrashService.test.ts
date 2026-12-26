jest.mock('../request', () => {
  class ApiBusinessError extends Error {
    code: number;
    constructor(code: number, message: string) {
      super(message);
      this.name = 'ApiBusinessError';
      this.code = code;
    }
  }
  return {
    __esModule: true,
    default: jest.fn(),
    ApiBusinessError,
  };
});

import request, { ApiBusinessError } from '../request';
import {
  TRASH_PAGE_SIZE,
  getTrashList,
  purgeBill,
  restoreBill,
} from '../services/bill';
import {
  TRASH_RETENTION_DAYS,
  formatTrashBillDate,
  formatTrashError,
  formatTrashTime,
  getTrashRemainingDays,
  isTrashBusinessError,
  parseServerDateTime,
} from '../utils/trash';

const mockRequest = request as jest.Mock;

describe('回收站接口契约（services/bill，issue #30）', () => {
  beforeEach(() => {
    mockRequest.mockReset();
  });

  it('getTrashList 传递 page/page_size/book_id 并解析 total/totalPage/list', async () => {
    mockRequest.mockResolvedValueOnce({
      code: 200,
      msg: '请求成功',
      data: {
        total: 2,
        totalPage: 1,
        list: [
          { id: 9, type_name: '餐饮', amount: 12.5, pay_type: 1, deleted_at: '2026-12-25 10:00:00' },
        ],
      },
    });

    const data = await getTrashList({ page: 2, page_size: 10, book_id: 3 });

    expect(mockRequest).toHaveBeenCalledWith(
      `/api/bill/trashList?page=2&page_size=10&book_id=3`,
      { method: 'GET' }
    );
    expect(data.total).toBe(2);
    expect(data.totalPage).toBe(1);
    expect(data.list).toHaveLength(1);
    expect(data.list[0].id).toBe(9);
  });

  it('getTrashList 默认 page=1、page_size=TRASH_PAGE_SIZE、book_id=0，异常 data 归一为空列表', async () => {
    mockRequest.mockResolvedValueOnce({ code: 200, data: null });

    const data = await getTrashList();

    expect(mockRequest).toHaveBeenCalledWith(
      `/api/bill/trashList?page=1&page_size=${TRASH_PAGE_SIZE}&book_id=0`,
      { method: 'GET' }
    );
    expect(data).toEqual({ total: 0, totalPage: 0, list: [] });
  });

  it('restoreBill 以 { id } 调用 POST /api/bill/restore 并返回恢复后的账单', async () => {
    const restored = { id: 9, type_name: '餐饮', version: 3, deleted_at: null };
    mockRequest.mockResolvedValueOnce({ code: 200, data: restored });

    const result = await restoreBill(9);

    expect(mockRequest).toHaveBeenCalledWith('/api/bill/restore', {
      method: 'POST',
      body: JSON.stringify({ id: 9 }),
    });
    expect(result).toEqual(restored);
  });

  it('purgeBill 以 { id } 调用 POST /api/bill/purge', async () => {
    mockRequest.mockResolvedValueOnce({ code: 200, data: { id: 9 } });

    await purgeBill(9);

    expect(mockRequest).toHaveBeenCalledWith('/api/bill/purge', {
      method: 'POST',
      body: JSON.stringify({ id: 9 }),
    });
  });

  it('restore/purge 的业务错误（410/404/400）原样抛出', async () => {
    mockRequest.mockRejectedValueOnce(new ApiBusinessError(410, '账单已超过30天保留期，无法恢复'));
    const restoreErr = await restoreBill(9).catch((e: any) => e);
    expect(restoreErr).toBeInstanceOf(ApiBusinessError);
    expect(restoreErr.code).toBe(410);
    expect(formatTrashError(restoreErr, '恢复失败')).toBe('账单已超过30天保留期，无法恢复');
    expect(isTrashBusinessError(restoreErr, 410)).toBe(true);

    mockRequest.mockRejectedValueOnce(new ApiBusinessError(400, '仅回收站中的账单可彻底删除'));
    const purgeErr = await purgeBill(9).catch((e: any) => e);
    expect(purgeErr.code).toBe(400);
    expect(formatTrashError(purgeErr, '删除失败')).toBe('仅回收站中的账单可彻底删除');
  });
});

describe('回收站工具函数（utils/trash）', () => {
  it('剩余天数按 expire_at 向上取整，缺失时按 deleted_at + 30 天兜底，过期归零', () => {
    const now = Date.parse('2026-12-26T12:00:00');
    expect(
      getTrashRemainingDays(
        { deleted_at: '2026-12-25 10:00:00', expire_at: '2027-01-24 10:00:00' },
        now
      )
    ).toBe(29);
    expect(
      getTrashRemainingDays({ deleted_at: '2026-12-26 10:00:00', expire_at: '' }, now)
    ).toBe(TRASH_RETENTION_DAYS);
    expect(
      getTrashRemainingDays(
        { deleted_at: '2026-11-01 10:00:00', expire_at: '2026-12-01 10:00:00' },
        now
      )
    ).toBe(0);
    expect(getTrashRemainingDays({ deleted_at: '', expire_at: '' }, now)).toBeNull();
  });

  it('parseServerDateTime 兼容无时区本地时间与 ISO 时区字符串', () => {
    expect(parseServerDateTime('2026-12-26 12:00:00')).toBe(Date.parse('2026-12-26T12:00:00'));
    expect(parseServerDateTime('2026-12-26T12:00:00+08:00')).toBe(
      Date.parse('2026-12-26T12:00:00+08:00')
    );
    expect(parseServerDateTime('')).toBeNull();
    expect(parseServerDateTime(null)).toBeNull();
  });

  it('formatTrashError 按业务码给出兜底提示，并归一网络错误', () => {
    expect(formatTrashError(new ApiBusinessError(410, ''), '恢复失败')).toBe(
      `账单已超过${TRASH_RETENTION_DAYS}天保留期，无法恢复`
    );
    expect(formatTrashError(new ApiBusinessError(404, ''), '恢复失败')).toBe('账单不存在或无权操作');
    expect(formatTrashError(new ApiBusinessError(400, ''), '删除失败')).toBe('参数错误');
    expect(formatTrashError(new Error('NETWORK_UNAVAILABLE'), '恢复失败')).toBe(
      '网络不可用，请检查网络后重试'
    );
    expect(formatTrashError(new Error('REQUEST_TIMEOUT'), '恢复失败')).toBe('请求超时，请稍后重试');
    expect(formatTrashError(new Error('其他错误'), '恢复失败')).toBe('其他错误');
    expect(formatTrashError(undefined, '恢复失败')).toBe('恢复失败');
  });

  it('时间展示格式化', () => {
    expect(formatTrashTime('2026-12-25 10:00:00')).toBe('2026-12-25 10:00');
    expect(formatTrashTime(null)).toBe('未知');
    expect(formatTrashBillDate('2026-12-20 12:00:00')).toBe('2026-12-20');
    expect(formatTrashBillDate('')).toBe('未知');
  });
});
