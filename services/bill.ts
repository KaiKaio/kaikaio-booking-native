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
import {
  getBillMonthCacheKeyForAccount,
  getBillStatsCacheKeyForAccount,
  pruneAccountBillMonthCaches,
} from '@/utils/storage';
import { isSamePageContent, mergeDailyBillPages, sumBillAmounts } from '../utils/billPaging';

/** 单页大小（issue #17：原写死 1000 且无翻页） */
export const BILL_PAGE_SIZE = 500;
/** 翻页安全上限：防御 totalPage 异常导致无限循环（issue #17） */
export const BILL_MAX_PAGES = 20;
/** 第 2 页起的并发请求窗口大小（issue #54） */
export const FETCH_PAGE_CONCURRENCY = 3;
/** 快照校验整轮重拉上限（issue #64） */
export const BILL_SNAPSHOT_MAX_ATTEMPTS = 3;
/** 金额对账容差（1 分钱，issue #64） */
const SNAPSHOT_SUM_TOLERANCE = 0.01;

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
 * 按 totalPage 拉取单月全部账单（issue #17 / issue #54 / issue #64）。
 * - 第 1 页请求参数与现状一致（start/end/orderBy/type_id/page/page_size），不带 with_summary（后端默认 true）；
 * - 先单独拉第 1 页以获取 totalPage 与合计；第 2 页起附加 with_summary=0，避免重复全月 SUM 聚合；
 * - 第 2..maxPages 页按 FETCH_PAGE_CONCURRENCY 并发窗口请求，结果按页号存储后按页顺序合并；
 * - 快照校验（issue #64）：totalPage > 1 时在并发拉页结束后再取一次第 1 页快照（pre/post），
 *   校验 totalPage 相同、页 1 账单 id 集合相同（整月未被 BILL_MAX_PAGES 截断时再校验金额合计与 summary 一致）；
 *   不一致则丢弃本轮整轮重拉，最多 BILL_SNAPSHOT_MAX_ATTEMPTS 轮，耗尽后返回最后一轮结果（尽力而为，不抛错）；
 * - 单页月（totalPage <= 1）不追加任何额外请求；
 * - signal 为每页共用的 AbortController signal（新请求 abort 旧请求时全部终止）；
 * - 返回 { list: 合并后的 DailyBill[], totalExpense, totalIncome, totalPage }。
 *   有 post 快照时页 1 与合计取 post（最新口径），否则取 pre；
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

  const fetchRound = async (): Promise<{ pre: BillListResponse; pages2N: DailyBill[][] }> => {
    if (signal?.aborted) {
      throw new Error('REQUEST_ABORTED');
    }

    const pre = await fetchPage(1, false);
    if (signal?.aborted) {
      throw new Error('REQUEST_ABORTED');
    }
    if (pre.code !== 200) {
      throw new Error(pre.msg || 'Failed to fetch bill list');
    }

    const totalPage = pre.data.totalPage;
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

    const pages2N: DailyBill[][] = [];
    for (let page = 2; page <= maxPages; page += 1) {
      const res = pageResults[page];
      if (!res || res.code !== 200) {
        throw new Error(res?.msg || `Failed to fetch bill list page ${page}`);
      }
      pages2N.push(res.data?.list ?? []);
    }

    return { pre, pages2N };
  };

  const isSummaryConsistent = (pages2N: DailyBill[][], post: BillListResponse): boolean => {
    const totals = sumBillAmounts([...(post.data.list ?? []), ...pages2N.flat()]);
    return (
      Math.abs(totals.expense - post.data.totalExpense) <= SNAPSHOT_SUM_TOLERANCE &&
      Math.abs(totals.income - post.data.totalIncome) <= SNAPSHOT_SUM_TOLERANCE
    );
  };

  let lastRound: { pre: BillListResponse; pages2N: DailyBill[][] } | null = null;
  let lastSnapshot: BillListResponse | null = null;

  for (let attempt = 1; attempt <= BILL_SNAPSHOT_MAX_ATTEMPTS; attempt += 1) {
    const round = await fetchRound();
    const maxPages = Math.min(round.pre.data.totalPage > 0 ? round.pre.data.totalPage : 1, BILL_MAX_PAGES);

    let snapshot: BillListResponse | null = null;
    if (maxPages > 1) {
      if (signal?.aborted) {
        throw new Error('REQUEST_ABORTED');
      }
      snapshot = await fetchPage(1, false);
      if (signal?.aborted) {
        throw new Error('REQUEST_ABORTED');
      }
      if (snapshot.code !== 200) {
        throw new Error(snapshot.msg || 'Failed to fetch bill list');
      }
    }

    lastRound = round;
    lastSnapshot = snapshot;

    const isStable =
      snapshot === null ||
      (round.pre.data.totalPage === snapshot.data.totalPage &&
        isSamePageContent(round.pre.data.list, snapshot.data.list) &&
        (round.pre.data.totalPage > BILL_MAX_PAGES || isSummaryConsistent(round.pages2N, snapshot)));

    if (isStable || attempt === BILL_SNAPSHOT_MAX_ATTEMPTS) {
      break;
    }
  }

  const finalRound = lastRound!;
  const page1Source = lastSnapshot ?? finalRound.pre;
  return {
    list: mergeDailyBillPages([page1Source.data.list ?? [], ...finalRound.pages2N]),
    totalExpense: page1Source.data.totalExpense,
    totalIncome: page1Source.data.totalIncome,
    totalPage: page1Source.data.totalPage,
  };
};

export interface BillMonthCacheData {
  month: string;
  summary: {
    totalExpense: number;
    totalIncome: number;
  };
  list: DailyBill[];
  updatedAt: number;
}

type LegacyBillMonthCacheData = BillMonthCacheData & {
  statistics?: StatisticsResponseData;
};

// 仅迁移路径使用：读取拆 key 前的旧整对象缓存（可能包含 statistics）
const loadBillMonthCacheLegacy = async (
  account: string,
  month: string,
  bookId: number = 0
): Promise<LegacyBillMonthCacheData | null> => {
  if (!account) return null;

  const raw = await AsyncStorage.getItem(getBillMonthCacheKeyForAccount(account, month, bookId));
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as LegacyBillMonthCacheData;
    if (!parsed?.month || !Array.isArray(parsed?.list)) {
      return null;
    }
    return parsed;
  } catch (error) {
    console.error('Failed to parse month cache', error);
    return null;
  }
};

export const saveBillStatisticsCache = async (
  account: string,
  month: string,
  statistics: StatisticsResponseData,
  bookId: number = 0
) => {
  if (!account) return;
  await AsyncStorage.setItem(
    getBillStatsCacheKeyForAccount(account, month, bookId),
    JSON.stringify({ month, statistics, updatedAt: Date.now() })
  );
};

export const loadBillStatisticsCache = async (
  account: string,
  month: string,
  bookId: number = 0
): Promise<StatisticsResponseData | null> => {
  if (!account) return null;
  const raw = await AsyncStorage.getItem(getBillStatsCacheKeyForAccount(account, month, bookId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { month?: string; statistics?: StatisticsResponseData };
    if (!parsed?.statistics) return null;
    return parsed.statistics;
  } catch (error) {
    console.error('Failed to parse statistics cache', error);
    return null;
  }
};

const migrateLegacyMonthStatistics = async (
  account: string,
  month: string,
  bookId: number
) => {
  try {
    const legacy = await loadBillMonthCacheLegacy(account, month, bookId);
    if (legacy?.statistics) {
      const cacheKey = getBillMonthCacheKeyForAccount(account, month, bookId);
      const legacyRaw = await AsyncStorage.getItem(cacheKey);
      if (legacyRaw) {
        const rest = { ...legacy, statistics: undefined };
        await AsyncStorage.setItem(cacheKey, JSON.stringify(rest));
        await saveBillStatisticsCache(account, month, legacy.statistics, bookId);
      }
    }
  } catch (error) {
    console.error('Failed to migrate legacy month cache statistics', error);
  }
};

// 保存月度账单列表缓存（不含统计；旧 key 若带 statistics 先迁移到统计 key，再写纯列表）
export const saveBillListCache = async (
  account: string,
  month: string,
  list: DailyBill[],
  summary: { totalExpense: number; totalIncome: number },
  bookId: number = 0
) => {
  if (!account) return;

  await migrateLegacyMonthStatistics(account, month, bookId);

  const cacheData: BillMonthCacheData = { month, summary, list, updatedAt: Date.now() };
  const cacheKey = getBillMonthCacheKeyForAccount(account, month, bookId);
  await AsyncStorage.setItem(cacheKey, JSON.stringify(cacheData));

  try {
    await pruneAccountBillMonthCaches(account, cacheKey);
  } catch (error) {
    console.error('Failed to prune month cache', error);
  }
};

export const loadBillListCache = async (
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
