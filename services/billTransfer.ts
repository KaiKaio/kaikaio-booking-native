import * as FileSystem from 'expo-file-system/legacy';
import request, { refreshAccessToken } from '../request';
import { getAuthToken } from '../utils/authStorage';
import { getApiUrl } from '../utils/serverConfig';
import { buildMappingPayload, parseExportFilename } from '../utils/billTransfer';
import type {
  ExportBillsParams,
  ExportBillsResult,
  ImportPreviewData,
  ImportResultData,
  ImportStrategy,
  PickedCsvFile,
  TransferMapping,
} from '../types/bill';

function appendMapping(formData: FormData, mapping?: TransferMapping): void {
  if (!mapping) return;
  const payload = buildMappingPayload(mapping);
  if (payload !== undefined) formData.append('mapping', payload);
}

export async function previewBillImport(params: {
  file: PickedCsvFile;
  mapping?: TransferMapping;
  bookId?: number;
}): Promise<ImportPreviewData> {
  const formData = new FormData();
  formData.append('file', {
    uri: params.file.uri,
    name: params.file.name,
    type: params.file.type || 'text/csv',
  } as any);
  appendMapping(formData, params.mapping);
  formData.append('book_id', String(params.bookId ?? 0));

  const res = await request('/api/bill/import/preview', {
    method: 'POST',
    body: formData,
    timeout: 60000,
  });
  return res.data;
}

export async function importBills(params: {
  file: PickedCsvFile;
  mapping?: TransferMapping;
  strategy: ImportStrategy;
  bookId?: number;
}): Promise<ImportResultData> {
  const formData = new FormData();
  formData.append('file', {
    uri: params.file.uri,
    name: params.file.name,
    type: params.file.type || 'text/csv',
  } as any);
  appendMapping(formData, params.mapping);
  formData.append('conflict', params.strategy);
  formData.append('book_id', String(params.bookId ?? 0));

  const res = await request('/api/bill/import', {
    method: 'POST',
    body: formData,
    timeout: 120000,
  });
  return res.data;
}

function getHeader(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const matchedKey = Object.keys(headers).find(key => key.toLowerCase() === name.toLowerCase());
  return matchedKey ? headers[matchedKey] : undefined;
}

export async function exportBills(params: ExportBillsParams): Promise<ExportBillsResult> {
  const format = params.format || 'csv';
  const start = params.start || '';
  const end = params.end || '';
  const query = new URLSearchParams({
    format,
    book_id: String(params.book_id ?? 0),
  });
  if (start && end) {
    query.append('start', start);
    query.append('end', end);
  }
  if (params.type_id !== undefined && params.type_id > 0) {
    query.append('type_id', String(params.type_id));
  }

  const url = getApiUrl(`/api/bill/export?${query.toString()}`);
  const fallbackFilename = `bills-${start || 'all'}-${end || 'all'}.${format}`;
  const initialFilename = parseExportFilename(null, fallbackFilename);
  const targetUri = `${FileSystem.cacheDirectory}${initialFilename}`;

  const download = (token: string | null) =>
    FileSystem.downloadAsync(url, targetUri, {
      headers: token ? { Authorization: token } : {},
    });

  let token = await getAuthToken();
  let result = await download(token);

  if (result.status === 401) {
    const refreshResult = await refreshAccessToken();
    if (refreshResult !== 'ok') {
      throw new Error('登录过期，请重新登录');
    }
    token = await getAuthToken();
    result = await download(token);
  }

  if (result.status !== 200) {
    let message = '';
    try {
      const body = await FileSystem.readAsStringAsync(result.uri);
      const parsed = JSON.parse(body);
      if (typeof parsed?.msg === 'string') message = parsed.msg;
    } catch {
      // 非 JSON 错误体忽略，走默认文案
    }
    try {
      await FileSystem.deleteAsync?.(result.uri, { idempotent: true });
    } catch {
      // 清理临时文件失败不影响错误抛出
    }
    throw new Error(message || '导出失败');
  }

  const responseHeaders = (result as any)?.headers as Record<string, string> | undefined;
  const filename = parseExportFilename(
    getHeader(responseHeaders, 'content-disposition'),
    initialFilename
  );
  const countHeader = getHeader(responseHeaders, 'x-export-count');
  const parsedCount = countHeader != null && countHeader !== '' ? Number(countHeader) : NaN;

  return {
    uri: result.uri,
    filename,
    mimeType: format === 'csv' ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    count: Number.isFinite(parsedCount) ? parsedCount : null,
  };
}
