import AsyncStorage from '@react-native-async-storage/async-storage';
import request from '../request';
import {
  BillListResponse,
  BillParams,
  EarliestItemDateResponse,
  AddBillParams,
  AddBillResponse,
  UpdateBillParams,
  UpdateBillResponse,
  StatisticsResponse,
  StatisticsResponseData,
  MonthListResponse,
  DailyBill,
  BillDetail,
  TrashBill,
  TrashListParams,
  TrashListResponse,
  TrashListResponseData,
} from '../types/bill';
import { getBillMonthCacheKeyForAccount, pruneAccountBillMonthCaches } from '@/utils/storage';
import { mergeDailyBillPages } from '../utils/billPaging';

/** 单页大小（issue #17：原写死 1000 且无翻页） */
export const BILL_PAGE_SIZE = 500;
/** 翻页安全上限：防御 totalPage 异常导致无限循环（issue #17） */
export const BILL_MAX_PAGES = 20;
/** 第 2 页起的并发请求窗口大小（issue #54） */
export const FETCH_PAGE_CONCURRENCY = 3;

export const getBillList = async (params: BillParams, signal?: AbortSignal): Promise<BillListResponse> => {
  // TODO: Replace with actual API base URL if needed
  const queryString = new URLSearchParams({
    start: params.start,
    end: params.end,
    ...(params.orderBy ? { orderBy: params.orderBy } : {}),
    ...(params.type_id ? { type_id: params.type_id.toString() } : {}),
    ...(params.page ? { page: params.page.toString() } : {}),
    ...(params.page_size ? { page_size: params.page_size.toString() } : {}),
    book_id: (params.book_id ?? 0).toString(),
  }).toString();

  return request(`/api/bill/list?${queryString}`, {
    method: 'GET',
    ...(signal ? { signal } : {}),
  });
};

/**
 * 按 totalPage 拉取单月全部账单（issue #17 / issue #54）。
 * - 第 1 页请求参数与现状一致（start/end/orderBy/type_id/page/page_size），不带 with_summary（后端默认 true）；
 * - 先单独拉第 1 页以获取 totalPage 与合计；第 2 页起附加 with_summary=0，避免重复全月 SUM 聚合；
 * - 第 2..maxPages 页按 FETCH_PAGE_CONCURRENCY 并发窗口请求，结果按页号存储后按页顺序合并；
 * - signal 为每页共用的 AbortController signal（新请求 abort 旧请求时全部终止）；
 * - 返回 { list: 合并后的 DailyBill[], totalExpense, totalIncome, totalPage }。
 *   totalExpense/totalIncome 取第一页返回值（全量口径，跨页一致）；
 * - 中途页 code !== 200：按页号顺序取第一个失败页抛错（并发下结果仍确定），由调用方按网络失败处理；
 * - 循环上限 BILL_MAX_PAGES，超过即停（截断优于死循环）。
 */
export const fetchMonthBillsPaged = async (
  params: { start: string; end: string; orderBy?: string; type_id?: number; book_id?: number },
  signal?: AbortSignal
): Promise<{ list: DailyBill[]; totalExpense: number; totalIncome: number; totalPage: number }> => {
  const fetchPage = async (page: number, withSummary: boolean): Promise<BillListResponse> => {
    const queryString = new URLSearchParams({
      start: params.start,
      end: params.end,
      ...(params.orderBy ? { orderBy: params.orderBy } : {}),
      ...(params.type_id ? { type_id: params.type_id.toString() } : {}),
      page: page.toString(),
      page_size: BILL_PAGE_SIZE.toString(),
      book_id: (params.book_id ?? 0).toString(),
      ...(withSummary ? { with_summary: '0' } : {}),
    }).toString();
    return request(`/api/bill/list?${queryString}`, {
      method: 'GET',
      raw: true,
      ...(signal ? { signal } : {}),
    }) as Promise<BillListResponse>;
  };

  if (signal?.aborted) {
    throw new Error('REQUEST_ABORTED');
  }

  const firstRes = await fetchPage(1, false);
  if (signal?.aborted) {
    throw new Error('REQUEST_ABORTED');
  }
  if (firstRes.code !== 200) {
    throw new Error(firstRes.msg || 'Failed to fetch bill list');
  }

  const totalExpense = firstRes.data.totalExpense;
  const totalIncome = firstRes.data.totalIncome;
  const totalPage = firstRes.data.totalPage;
  const maxPages = Math.min(totalPage > 0 ? totalPage : 1, BILL_MAX_PAGES);

  // 第 2 页起并发拉取，按页号存放结果，保证后续按页顺序合并与报错
  const pageResults: Array<BillListResponse | undefined> = new Array(maxPages + 1);
  let nextPage = 2;
  const worker = async () => {
    while (nextPage <= maxPages) {
      if (signal?.aborted) {
        throw new Error('REQUEST_ABORTED');
      }
      const page = nextPage;
      nextPage += 1;
      const res = await fetchPage(page, true);
      if (signal?.aborted) {
        throw new Error('REQUEST_ABORTED');
      }
      pageResults[page] = res;
    }
  };

  const workerCount = Math.min(FETCH_PAGE_CONCURRENCY, Math.max(0, maxPages - 1));
  if (workerCount > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }
  if (signal?.aborted) {
    throw new Error('REQUEST_ABORTED');
  }

  const pages: DailyBill[][] = [firstRes.data.list ?? []];
  for (let page = 2; page <= maxPages; page += 1) {
    const res = pageResults[page];
    if (!res || res.code !== 200) {
      throw new Error(res?.msg || `Failed to fetch bill list page ${page}`);
    }
    pages.push(res.data?.list ?? []);
  }

  return {
    list: mergeDailyBillPages(pages),
    totalExpense,
    totalIncome,
    totalPage,
  };
};

export interface BillMonthCacheData {
  month: string;
  summary: {
    totalExpense: number;
    totalIncome: number;
  };
  list: DailyBill[];
  statistics?: StatisticsResponseData;
  updatedAt: number;
}

// 保存月度账单到缓存中
export const saveBillMonthCache = async (
  account: string,
  month: string,
  list: DailyBill[],
  summary: { totalExpense: number; totalIncome: number },
  bookId: number = 0,
  statistics?: StatisticsResponseData
) => {
  if (!account) return;

  const cacheData: BillMonthCacheData = {
    month,
    summary,
    list,
    statistics,
    updatedAt: Date.now(),
  };

  const cacheKey = getBillMonthCacheKeyForAccount(account, month, bookId);
  await AsyncStorage.setItem(cacheKey, JSON.stringify(cacheData));

  try {
    await pruneAccountBillMonthCaches(account, cacheKey);
  } catch (error) {
    console.error('Failed to prune month cache', error);
  }
};

export const loadBillMonthCache = async (
  account: string,
  month: string,
  bookId: number = 0
): Promise<BillMonthCacheData | null> => {
  if (!account) return null;

  const raw = await AsyncStorage.getItem(getBillMonthCacheKeyForAccount(account, month, bookId));
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as BillMonthCacheData;
    if (!parsed?.month || !Array.isArray(parsed?.list)) {
      return null;
    }
    return parsed;
  } catch (error) {
    console.error('Failed to parse month cache', error);
    return null;
  }
};


export const addBill = async (params: AddBillParams): Promise<AddBillResponse> => {
  return request('/api/bill/add', {
    method: 'POST',
    body: JSON.stringify(params),
    timeout: 10000, // 10 seconds timeout as requested
  });
};

export const deleteBill = async (
  id: number,
  options: { baseVersion?: number; raw?: boolean } = {}
): Promise<any> => {
  const body: Record<string, any> = { id };
  if (options.baseVersion !== undefined) body.base_version = options.baseVersion;
  return request('/api/bill/delete', {
    method: 'POST',
    body: JSON.stringify(body),
    ...(options.raw ? { raw: true } : {}),
  });
};

export const updateBill = async (params: UpdateBillParams): Promise<UpdateBillResponse> => {
  return request('/api/bill/update', {
    method: 'POST',
    body: JSON.stringify(params),
  });
};

export const getBillStatistics = async (
  start: string,
  end: string,
  bookId: number = 0,
  signal?: AbortSignal
): Promise<StatisticsResponse> => {
  const queryString = new URLSearchParams({
    start,
    end,
    book_id: bookId.toString(),
  }).toString();
  return request(`/api/bill/data?${queryString}`, {
    method: 'GET',
    signal,
  });
};

// 查询某类型账单最早日期
export const getEarliestItemDate = async (
  type_id?: number,
  bookId: number = 0
): Promise<EarliestItemDateResponse> => {
  const queryString = new URLSearchParams({
    ...(type_id ? { type_id: type_id?.toString() } : {}),
    book_id: bookId.toString(),
  }).toString();

  return request(`/api/bill/getEarliestItemDate?${queryString}`, {
    method: 'GET'
  });
};

// 按某类型（或所有类型）查询月份列表
export const getMonthList = async (
  type_id?: number,
  bookId: number = 0
): Promise<MonthListResponse> => {
  const queryString = new URLSearchParams({
    ...(type_id ? { type_id: type_id?.toString() } : {}),
    book_id: bookId.toString(),
  }).toString();

  return request(`/api/bill/getMonthList?${queryString}`, {
    method: 'GET'
  });
};

// 单条账单移动到指定账本
export const moveBillToBook = async (
  id: number,
  bookId: number,
  baseVersion?: number
): Promise<{ code: number; msg?: string; data: BillDetail | null }> => {
  const body: Record<string, any> = { id, book_id: bookId };
  if (baseVersion !== undefined) body.base_version = baseVersion;
  return request('/api/bill/moveBook', {
    method: 'POST',
    body: JSON.stringify(body),
  });
};

// ===== 回收站（issue #30） =====
/** 回收站列表单页大小（后端上限 100） */
export const TRASH_PAGE_SIZE = 20;

// 回收站列表：本用户指定账本 30 天保留期内的已删除账单，按 deleted_at 倒序
export const getTrashList = async (params: TrashListParams = {}): Promise<TrashListResponseData> => {
  const queryString = new URLSearchParams({
    page: (params.page ?? 1).toString(),
    page_size: (params.page_size ?? TRASH_PAGE_SIZE).toString(),
    book_id: (params.book_id ?? 0).toString(),
  }).toString();

  const res: TrashListResponse = await request(`/api/bill/trashList?${queryString}`, {
    method: 'GET',
  });
  const data = res?.data;
  return {
    total: Number(data?.total) || 0,
    totalPage: Number(data?.totalPage) || 0,
    list: Array.isArray(data?.list) ? (data!.list as TrashBill[]) : [],
  };
};

// 恢复回收站账单：成功返回恢复后的完整账单；超 30 天（业务码 410）、不存在/他人（404）抛 ApiBusinessError
export const restoreBill = async (id: number, baseVersion?: number): Promise<BillDetail | null> => {
  const body: Record<string, any> = { id };
  if (baseVersion !== undefined) body.base_version = baseVersion;
  const res: { code: number; msg?: string; data: BillDetail | null } = await request('/api/bill/restore', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return res?.data ?? null;
};

// 彻底删除回收站账单：仅回收站中账单可删除（业务码 400）、不存在（404）抛 ApiBusinessError
export const purgeBill = async (id: number): Promise<void> => {
  await request('/api/bill/purge', {
    method: 'POST',
    body: JSON.stringify({ id }),
  });
};
