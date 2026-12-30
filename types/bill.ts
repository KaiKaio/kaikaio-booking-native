import { ApiResponse } from './common';
export interface BillParams {
  start: string; // YYYY-MM-DD 00:00:00
  end: string;   // YYYY-MM-DD 23:59:59
  orderBy?: string;
  type_id?: number;
  page?: number;
  page_size?: number;
  book_id?: number; // 0 = 默认账本
}

export interface BillDetail {
  id: number;
  pay_type: number; // 1=支出, 2=收入（后端 normalizePayType 归一）
  amount: number; // 后端 normalizeAmount 归一，恒为 number
  date: string;
  type_id: number;
  type_name: string;
  remark: string;
  create_time: string;
  client_local_id?: string;
  book_id?: number;
  version?: number; // 行版本号（后端列表/更新响应带）；老数据可能缺省
}

export interface DailyBill {
  date: string;
  bills: BillDetail[];
}

export interface BillListResponseData {
  totalExpense: number;
  totalIncome: number;
  totalPage: number;
  list: DailyBill[];
}

export interface BillListResponse {
  code: number;
  msg: string;
  data: BillListResponseData;
}

// 表单提交的账单数据（原定义于 components/BillForm.tsx，issue #21 领域化）
export interface BillData {
  amount: number;
  category: number; // id
  categoryName: string;
  date: string; // YYYY-MM-DD
  remark: string;
  type: '1' | '2'; // '1': expense, '2': income
}

export interface AddBillParams {
  amount: number;
  type_id: number;
  type_name: string;
  date: number;
  pay_type: number;
  remark?: string;
  client_local_id?: string; // 本地生成的唯一 ID，用于同步后匹配
  book_id?: number; // 0 = 默认账本
}

export interface AddBillResponse {
  code: number;
  msg: string;
  data: (BillDetail & { client_local_id?: string }) | null;
}

export interface UpdateBillParams extends AddBillParams {
  id: number;
  base_version?: number;
}

export interface UpdateBillResponse {
  code: number;
  msg: string;
  data: BillDetail | null;
}

export interface StatisticsData {
  type_id: number;
  type_name: string;
  pay_type: number;
  amount: number;
  number: number;
}

export interface StatisticsResponseData {
  total_expense: string;
  total_income: string;
  total_data: StatisticsData[];
}

export interface StatisticsResponse {
  code: number;
  msg: string;
  data: StatisticsResponseData;
}

export interface EarliestItemDateResponse {
  code: number;
  msg: string;
  data: string // "2020-11-10T12:16:59.000Z"
}

export type MonthListResponse = ApiResponse<string[]>; // ["2020/11", "2020/12", "2021/01", ...]

// ===== 回收站（issue #30） =====
export interface TrashBill {
  id: number;
  book_id: number;
  pay_type: '1' | '2' | number;
  amount: string | number;
  date: string;
  type_id: number;
  type_name: string;
  remark: string;
  client_local_id?: string;
  version: number;
  deleted_at: string;
  expire_at: string;
}

export interface TrashListParams {
  page?: number;
  page_size?: number;
  book_id?: number;
}

export interface TrashListResponseData {
  total: number;
  totalPage: number;
  list: TrashBill[];
}

export interface TrashListResponse {
  code: number;
  msg?: string;
  data: TrashListResponseData | null;
}

// ===== 账单 CSV 导入 / 导出（issue #55） =====
export type TransferField = 'type_name' | 'amount' | 'pay_type' | 'date' | 'remark';
export type TransferMapping = Partial<Record<TransferField, string>>;
export type ImportStrategy = 'allow' | 'skip' | 'overwrite';
export interface ImportPreviewSample { row: number; type_name: string; amount: number; pay_type: number; date: string; remark: string; }
export interface ImportRowError { row: number; reasons: string[]; raw: Record<string, any>; }
export interface ImportPreviewData { headers: string[]; mapping: TransferMapping; unmappedHeaders: string[]; total: number; valid: number; invalid: number; sample: ImportPreviewSample[]; errors: ImportRowError[]; errorCount?: number; }
export interface ImportResultData { total: number; imported: number; invalid: number; skipped: number; updated: number; strategy: ImportStrategy; book_id: number; mapping: TransferMapping; errors: ImportRowError[]; conflicts: ImportRowError[]; }
export type ExportFormat = 'csv' | 'xlsx';
export interface ExportBillsParams { format: ExportFormat; start?: string; end?: string; book_id?: number; type_id?: number; }
export interface ExportBillsResult { uri: string; filename: string; mimeType: string; count: number | null; }
export interface PickedCsvFile { uri: string; name: string; type?: string; }