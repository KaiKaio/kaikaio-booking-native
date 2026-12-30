export type RestoreStrategy = 'skip' | 'overwrite';

export interface BackupBookItem {
  name: string;
}

export interface BackupTypeItem {
  name: string;
  type: number | string;
  icon?: string;
}

export interface BackupBillItem {
  book_name?: string | null;
  date: string;
  amount: number | string;
  pay_type: number | string;
  type_name: string;
  remark?: string;
  client_local_id?: string | null;
  recurring_cfg_id?: string | null;
  recurring_due_date?: string | null;
}

export interface BackupBudgetItem {
  book_name?: string | null;
  scope: string;
  category_name?: string | null;
  amount: number | string;
  updated_at?: number;
}

export interface BackupBudgetMonthlyItem {
  book_name?: string | null;
  month: string;
  scope: string;
  category_name?: string | null;
  amount: number | string;
  carried_in?: number | string;
  updated_at?: number;
}

export interface BackupConfigSyncItem {
  type: string;
  config_id: string;
  payload?: any;
  deleted?: boolean;
  updated_at?: number;
}

export interface BackupData {
  books?: BackupBookItem[];
  types?: BackupTypeItem[];
  bills?: BackupBillItem[];
  budgets?: BackupBudgetItem[];
  budget_monthly?: BackupBudgetMonthlyItem[];
  config_sync?: BackupConfigSyncItem[];
}

export interface BackupPayload {
  format: string;
  version: number;
  exportedAt?: string;
  data: BackupData;
}

export interface RestoreCounts {
  restored: number;
  updated: number;
  skipped: number;
  invalid: number;
}

export interface RestoreBillCounts extends RestoreCounts {
  total: number;
}

export interface RestoreErrorItem {
  section: string;
  index: number;
  reason: string;
}

export interface RestoreSummary {
  books: { created: number };
  types: { created: number };
  bills: RestoreBillCounts;
  budgets: RestoreCounts;
  budget_monthly: RestoreCounts;
  config_sync: RestoreCounts;
  errors: RestoreErrorItem[];
  errorCount: number;
}
