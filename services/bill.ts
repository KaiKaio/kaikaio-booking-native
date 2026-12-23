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
} from '../types/bill';
import { getBillMonthCacheKeyForAccount } from '@/utils/storage';

export const getBillList = async (params: BillParams, signal?: AbortSignal): Promise<BillListResponse> => {
  // TODO: Replace with actual API base URL if needed
  const queryString = new URLSearchParams({
    start: params.start,
    end: params.end,
    ...(params.orderBy ? { orderBy: params.orderBy } : {}),
    ...(params.type_id ? { type_id: params.type_id.toString() } : {}),
    ...(params.page ? { page: params.page.toString() } : {}),
    ...(params.page_size ? { page_size: params.page_size.toString() } : {}),
  }).toString();

  return request(`/api/bill/list?${queryString}`, {
    method: 'GET',
    ...(signal ? { signal } : {}),
  });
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
    getBillMonthCacheKeyForAccount(account, month),
    JSON.stringify(cacheData)
  );
};

export const loadBillMonthCache = async (
  account: string,
  month: string
): Promise<BillMonthCacheData | null> => {
  if (!account) return null;

  const raw = await AsyncStorage.getItem(getBillMonthCacheKeyForAccount(account, month));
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

export const getBillStatistics = async (start: string, end: string): Promise<StatisticsResponse> => {
  const queryString = new URLSearchParams({ start, end }).toString();
  return request(`/api/bill/data?${queryString}`, {
    method: 'GET',
  });
};

// 查询某类型账单最早日期
export const getEarliestItemDate = async (type_id?: number): Promise<EarliestItemDateResponse> => {
  const queryString = new URLSearchParams({
    ...(type_id ? { type_id: type_id?.toString() } : {}),
  }).toString();

  return request(`/api/bill/getEarliestItemDate?${queryString}`, {
    method: 'GET'
  });
};

// 按某类型（或所有类型）查询月份列表
export const getMonthList = async (type_id?: number): Promise<MonthListResponse> => {
  const queryString = new URLSearchParams({
    ...(type_id ? { type_id: type_id?.toString() } : {}),
  }).toString();

  return request(`/api/bill/getMonthList?${queryString}`, {
    method: 'GET'
  });
};
