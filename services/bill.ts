import AsyncStorage from '@react-native-async-storage/async-storage';
import request from '../request';
import {
  BillListResponse,
  BillParams,
  EarliestItemDateResponse,
  AddBillParams,
  AddBillResponse,
  UpdateBillResponse,
  StatisticsResponse,
  StatisticsResponseData,
  MonthListResponse,
  DailyBill,
  BillDetail,
} from '../types/bill';
import { getBillMonthCacheKeyForAccount } from '@/utils/storage';
import { mergeDailyBillPages } from '../utils/billPaging';

/** 单页大小（issue #17：原写死 1000 且无翻页） */
export const BILL_PAGE_SIZE = 500;
/** 翻页安全上限：防御 totalPage 异常导致无限循环（issue #17） */
export const BILL_MAX_PAGES = 20;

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
 * 按 totalPage 循环拉取单月全部账单（issue #17）。
 * - 第 1 页请求参数与现状一致（start/end/orderBy/type_id/page/page_size）；
 * - 之后逐页请求，signal 为每页共用的 AbortController signal（新请求 abort 旧请求时全部终止）；
 * - 返回 { list: 合并后的 DailyBill[], totalExpense, totalIncome, totalPage }。
 *   totalExpense/totalIncome 取第一页返回值（全量口径，跨页一致）；
 * - 中途页 code !== 200：抛错（由调用方按网络失败处理，保留缓存路径）；
 * - 循环上限 BILL_MAX_PAGES，超过即停（截断优于死循环）。
 */
export const fetchMonthBillsPaged = async (
  params: { start: string; end: string; orderBy?: string; type_id?: number; book_id?: number },
  signal?: AbortSignal
): Promise<{ list: DailyBill[]; totalExpense: number; totalIncome: number; totalPage: number }> => {
  const fetchPage = async (page: number): Promise<BillListResponse> => {
    const queryString = new URLSearchParams({
      start: params.start,
      end: params.end,
      ...(params.orderBy ? { orderBy: params.orderBy } : {}),
      ...(params.type_id ? { type_id: params.type_id.toString() } : {}),
      page: page.toString(),
      page_size: BILL_PAGE_SIZE.toString(),
      book_id: (params.book_id ?? 0).toString(),
    }).toString();
    return request(`/api/bill/list?${queryString}`, {
      method: 'GET',
      raw: true,
      ...(signal ? { signal } : {}),
    }) as Promise<BillListResponse>;
  };

  const firstRes = await fetchPage(1);
  if (firstRes.code !== 200) {
    throw new Error(firstRes.msg || 'Failed to fetch bill list');
  }

  const totalExpense = firstRes.data.totalExpense;
  const totalIncome = firstRes.data.totalIncome;
  const totalPage = firstRes.data.totalPage;
  const pages: DailyBill[][] = [firstRes.data.list ?? []];

  const maxPages = Math.min(totalPage > 0 ? totalPage : 1, BILL_MAX_PAGES);
  for (let page = 2; page <= maxPages; page += 1) {
    if (signal?.aborted) {
      throw new Error('REQUEST_ABORTED');
    }
    const res = await fetchPage(page);
    if (res.code !== 200) {
      throw new Error(res.msg || `Failed to fetch bill list page ${page}`);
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

  await AsyncStorage.setItem(
    getBillMonthCacheKeyForAccount(account, month, bookId),
    JSON.stringify(cacheData)
  );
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

export const deleteBill = async (id: number): Promise<any> => {
  return request(`/api/bill/delete`, {
    method: 'POST',
    body: JSON.stringify({ id }),
  });
};

export const updateBill = async (params: AddBillParams & { id: number }): Promise<UpdateBillResponse> => {
  return request('/api/bill/update', {
    method: 'POST',
    body: JSON.stringify(params),
  });
};

export const getBillStatistics = async (
  start: string,
  end: string,
  bookId: number = 0
): Promise<StatisticsResponse> => {
  const queryString = new URLSearchParams({
    start,
    end,
    book_id: bookId.toString(),
  }).toString();
  return request(`/api/bill/data?${queryString}`, {
    method: 'GET',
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
  bookId: number
): Promise<{ code: number; msg?: string; data: BillDetail | null }> => {
  return request('/api/bill/moveBook', {
    method: 'POST',
    body: JSON.stringify({ id, book_id: bookId }),
  });
};
