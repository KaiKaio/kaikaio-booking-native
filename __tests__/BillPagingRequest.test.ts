import request from '../request';
import {
  BILL_MAX_PAGES,
  BILL_SNAPSHOT_MAX_ATTEMPTS,
  FETCH_PAGE_CONCURRENCY,
  fetchMonthBillsPaged,
} from '../services/bill';
import type { BillListResponse } from '../types/bill';

jest.mock('../request', () => ({ __esModule: true, default: jest.fn() }));

jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (key: string) => (store.has(key) ? store.get(key)! : null)),
      setItem: jest.fn(async (key: string, value: string) => {
        store.set(key, value);
      }),
      removeItem: jest.fn(async (key: string) => {
        store.delete(key);
      }),
      getAllKeys: jest.fn(async () => Array.from(store.keys())),
      multiRemove: jest.fn(async (keys: string[]) => {
        keys.forEach(key => store.delete(key));
      }),
      clear: jest.fn(async () => {
        store.clear();
      }),
    },
  };
});

const mockedRequest = request as jest.MockedFunction<typeof request>;

const params = { start: '2026-12-01', end: '2026-12-31' };

const getPageFromUrl = (url: string): number => {
  const parsed = new URL(url, 'http://localhost');
  return Number(parsed.searchParams.get('page'));
};

const makePageResponse = (page: number, totalPage: number, page1BillId?: number): BillListResponse => {
  const date = `2026-12-${String(page).padStart(2, '0')}`;
  const billId = page === 1 && page1BillId !== undefined ? page1BillId : page;
  return {
    code: 200,
    msg: '',
    data: {
      totalExpense: page === 1 ? (totalPage * (totalPage + 1)) / 2 : 0,
      totalIncome: 0,
      totalPage,
      list: [
        {
          date,
          bills: [
            {
              id: billId,
              pay_type: 1,
              amount: page,
              date,
              type_id: 1,
              type_name: '餐饮',
              remark: `bill-${billId}`,
              create_time: `${date} 12:00:00`,
            },
          ],
        },
      ],
    },
  };
};

const collectIds = (
  groups: Array<{ date: string; bills: Array<{ id: number }> }>
): number[] => groups.flatMap(group => group.bills.map(bill => bill.id));

describe('fetchMonthBillsPaged (issue #54)', () => {
  beforeEach(() => {
    mockedRequest.mockReset();
  });

  it('a) totalPage = 1：仅请求 1 次，URL 不含 with_summary，合计取第 1 页', async () => {
    mockedRequest.mockImplementation(async (url: string) => makePageResponse(getPageFromUrl(url), 1));

    const result = await fetchMonthBillsPaged(params);

    expect(mockedRequest).toHaveBeenCalledTimes(1);
    const urls = mockedRequest.mock.calls.map(call => call[0] as string);
    expect(urls[0]).not.toContain('with_summary');
    expect(result.totalPage).toBe(1);
    expect(result.totalExpense).toBe(1);
    expect(result.totalIncome).toBe(0);
    expect(collectIds(result.list)).toEqual([1]);
  });

  it('b) totalPage = 7：第 1 页无 with_summary，其余页带 with_summary=0，按页序合并', async () => {
    mockedRequest.mockImplementation(async (url: string) => makePageResponse(getPageFromUrl(url), 7));

    const result = await fetchMonthBillsPaged(params);

    expect(mockedRequest).toHaveBeenCalledTimes(8);
    const urls = mockedRequest.mock.calls.map(call => call[0] as string);
    const pages = urls.map(getPageFromUrl).sort((a, b) => a - b);
    expect(pages).toEqual([1, 1, 2, 3, 4, 5, 6, 7]);

    urls.forEach(url => {
      const page = getPageFromUrl(url);
      if (page === 1) {
        expect(url).not.toContain('with_summary');
      } else {
        expect(url).toContain('with_summary=0');
      }
    });

    expect(collectIds(result.list)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(result.totalExpense).toBe(28);
    expect(result.totalIncome).toBe(0);
    expect(result.totalPage).toBe(7);
  });

  it('c) 并发窗口：最大在途请求数处于 [2, FETCH_PAGE_CONCURRENCY]', async () => {
    let inFlight = 0;
    let maxInFlight = 0;

    mockedRequest.mockImplementation((url: string) => {
      const page = getPageFromUrl(url);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<BillListResponse>(resolve => {
        setTimeout(() => {
          inFlight -= 1;
          resolve(makePageResponse(page, 7));
        }, 0);
      });
    });

    const result = await fetchMonthBillsPaged(params);

    expect(mockedRequest).toHaveBeenCalledTimes(8);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
    expect(maxInFlight).toBeLessThanOrEqual(FETCH_PAGE_CONCURRENCY);
    expect(collectIds(result.list)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('d) maxPages 上限：totalPage = 50 时只请求 BILL_MAX_PAGES 页', async () => {
    mockedRequest.mockImplementation(async (url: string) => makePageResponse(getPageFromUrl(url), 50));

    const result = await fetchMonthBillsPaged(params);

    expect(BILL_MAX_PAGES).toBe(20);
    expect(mockedRequest).toHaveBeenCalledTimes(BILL_MAX_PAGES + 1);
    const pages = mockedRequest.mock.calls
      .map(call => getPageFromUrl(call[0] as string))
      .sort((a, b) => a - b);
    expect(pages).toEqual([1, ...Array.from({ length: BILL_MAX_PAGES }, (_, i) => i + 1)]);
    expect(result.totalPage).toBe(50);
    expect(collectIds(result.list)).toHaveLength(BILL_MAX_PAGES);
  });

  it('e) 中途页失败：按页号顺序抛第一个失败页错误', async () => {
    mockedRequest.mockImplementation(async (url: string) => {
      const page = getPageFromUrl(url);
      if (page === 3) {
        return { code: 500, msg: 'boom3', data: undefined } as unknown as BillListResponse;
      }
      if (page === 4) {
        return { code: 500, msg: 'boom4', data: undefined } as unknown as BillListResponse;
      }
      return makePageResponse(page, 5);
    });

    await expect(fetchMonthBillsPaged(params)).rejects.toThrow('boom3');
  });

  it('f) 预置已 abort：抛 REQUEST_ABORTED 且不发起任何请求', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(fetchMonthBillsPaged(params, controller.signal)).rejects.toThrow('REQUEST_ABORTED');
    expect(mockedRequest).not.toHaveBeenCalled();
  });
});

describe('issue #64 快照校验重拉', () => {
  beforeEach(() => {
    mockedRequest.mockReset();
  });

  it('1) 拉页途中数据变动 → 整轮重拉后稳定', async () => {
    let call = 0;
    mockedRequest.mockImplementation(async (url: string) => {
      call += 1;
      const page = getPageFromUrl(url);
      if (call <= 8) {
        if (call === 8) {
          return makePageResponse(1, 8);
        }
        return makePageResponse(page, 7);
      }
      return makePageResponse(page, 8);
    });

    const result = await fetchMonthBillsPaged(params);

    expect(mockedRequest).toHaveBeenCalledTimes(17);
    expect(result.totalPage).toBe(8);
    expect(collectIds(result.list)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(result.totalExpense).toBe(36);
  });

  it('2) 持续不一致 → 重试 3 轮后尽力而为返回', async () => {
    let nextIsPre = true;
    mockedRequest.mockImplementation(async (url: string) => {
      const page = getPageFromUrl(url);
      if (page === 1) {
        const isPre = nextIsPre;
        nextIsPre = !isPre;
        const billId = isPre ? 1 : 100;
        return makePageResponse(1, 7, billId);
      }
      return makePageResponse(page, 7);
    });

    const result = await fetchMonthBillsPaged(params);

    expect(mockedRequest).toHaveBeenCalledTimes(BILL_SNAPSHOT_MAX_ATTEMPTS * 8);
    expect(result.totalPage).toBe(7);
    expect(collectIds(result.list)).toEqual([100, 2, 3, 4, 5, 6, 7]);
  });

  it('3) 仅 summary 对账不一致（C3）→ 重拉', async () => {
    let call = 0;
    mockedRequest.mockImplementation(async (url: string) => {
      call += 1;
      const page = getPageFromUrl(url);
      const res = makePageResponse(page, 7);
      if (call <= 8) {
        if (page === 1 && call === 8) {
          res.data.totalExpense = 27.5;
        }
        return res;
      }
      if (page === 1) {
        res.data.totalExpense = 27.5;
      }
      if (page === 3) {
        res.data.list[0].bills[0].amount = 2.5;
      }
      return res;
    });

    const result = await fetchMonthBillsPaged(params);

    expect(mockedRequest).toHaveBeenCalledTimes(16);
    expect(result.totalExpense).toBe(27.5);
    expect(collectIds(result.list)).toContain(3);
  });
});
