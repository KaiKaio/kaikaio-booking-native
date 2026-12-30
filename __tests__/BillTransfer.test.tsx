import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(),
}));

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));

jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  downloadAsync: jest.fn(),
  deleteAsync: jest.fn(async () => undefined),
  readAsStringAsync: jest.fn(async () => '{}'),
}));

jest.mock('react-native-vector-icons/MaterialIcons', () => {
  const R = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return (props: any) => R.createElement(View, props);
});

jest.mock('../request', () => {
  class ApiBusinessError extends Error {
    code: number;
    constructor(code: number, message: string) {
      super(message);
      this.name = 'ApiBusinessError';
      this.code = code;
    }
  }
  return { __esModule: true, default: jest.fn(), refreshAccessToken: jest.fn(), ApiBusinessError };
});

jest.mock('../services/billTransfer', () => ({
  previewBillImport: jest.fn(),
  importBills: jest.fn(),
  exportBills: jest.fn(),
}));

const mockBookContext = {
  currentBookId: 3,
  currentBookName: '家庭账本',
};
jest.mock('../context/BookContext', () => ({
  useBook: () => mockBookContext,
}));

jest.mock('../utils/storage', () => ({
  clearAllUserBillMonthCaches: jest.fn(async () => undefined),
}));

import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import BillTransfer from '../pages/BillTransfer';
import { exportBills, importBills, previewBillImport } from '../services/billTransfer';
import type { ImportPreviewData, ImportResultData } from '../types/bill';
import { billRefreshBus } from '../utils/refreshBus';
import { clearAllUserBillMonthCaches } from '../utils/storage';

const mockGetDocumentAsync = DocumentPicker.getDocumentAsync as jest.Mock;
const mockIsSharingAvailable = Sharing.isAvailableAsync as jest.Mock;
const mockShareAsync = Sharing.shareAsync as jest.Mock;
const mockPreviewBillImport = previewBillImport as jest.Mock;
const mockImportBills = importBills as jest.Mock;
const mockExportBills = exportBills as jest.Mock;
const mockClearCaches = clearAllUserBillMonthCaches as jest.Mock;

const PICKED_ASSET = {
  uri: 'file:///cache/test-bills.csv',
  name: 'test-bills.csv',
  mimeType: 'text/csv',
};

const PREVIEW_DATA: ImportPreviewData = {
  headers: ['分类', '分类2', '金额', '收支', '日期', '备注', '额外列'],
  mapping: {
    type_name: '分类',
    amount: '金额',
    pay_type: '收支',
    date: '日期',
    remark: '备注',
  },
  unmappedHeaders: ['额外列'],
  total: 8,
  valid: 7,
  invalid: 1,
  sample: [
    { row: 1, type_name: '餐饮', amount: 25.5, pay_type: 1, date: '2026-12-01', remark: '午饭' },
    { row: 2, type_name: '工资', amount: 8000, pay_type: 2, date: '2026-12-05', remark: '' },
  ],
  errors: [{ row: 3, reasons: ['金额格式错误'], raw: { 金额: 'abc' } }],
  errorCount: 1,
};

const IMPORT_RESULT: ImportResultData = {
  total: 8,
  imported: 5,
  invalid: 1,
  skipped: 1,
  updated: 1,
  strategy: 'skip',
  book_id: 3,
  mapping: PREVIEW_DATA.mapping,
  errors: [{ row: 6, reasons: ['日期格式错误'], raw: {} }],
  conflicts: [{ row: 2, reasons: ['重复账单'], raw: {} }],
};

let notifySpy: jest.SpyInstance;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise(resolve => setImmediate(resolve));
  });
}

async function renderPage() {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<BillTransfer />);
  });
  await flush();
  return renderer;
}

function childrenText(children: any): string {
  if (typeof children === 'string' || typeof children === 'number') {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map(childrenText).join('');
  }
  return '';
}

function collectExactPressables(renderer: TestRenderer.ReactTestRenderer, label: string) {
  const textNodes = renderer.root.findAll(
    (n: any) => n.props && childrenText(n.props.children).trim() === label
  );
  const pressables: any[] = [];
  for (const textNode of textNodes) {
    let node: any = textNode;
    while (node) {
      if (typeof node.props?.onPress === 'function') {
        if (!pressables.includes(node)) pressables.push(node);
        break;
      }
      node = node.parent;
    }
  }
  return pressables;
}

async function pressByText(
  renderer: TestRenderer.ReactTestRenderer,
  label: string,
  which: 'first' | 'last' = 'first'
) {
  const pressables = collectExactPressables(renderer, label);
  if (pressables.length === 0) {
    throw new Error(`No pressable found for exact text: ${label}`);
  }
  const target = which === 'last' ? pressables[pressables.length - 1] : pressables[0];
  await act(async () => {
    await target.props.onPress();
  });
  await flush();
}

async function changeInput(
  renderer: TestRenderer.ReactTestRenderer,
  placeholder: string,
  value: string
) {
  const inputs = renderer.root.findAll(
    (n: any) => n.props?.placeholder === placeholder && typeof n.props?.onChangeText === 'function'
  );
  expect(inputs.length).toBeGreaterThan(0);
  await act(async () => {
    inputs[0].props.onChangeText(value);
  });
  await flush();
}

function hasText(renderer: TestRenderer.ReactTestRenderer, text: string): boolean {
  return (
    renderer.root.findAll((n: any) => n.props && childrenText(n.props.children).includes(text)).length > 0
  );
}

async function pickFileAndPreview(renderer: TestRenderer.ReactTestRenderer) {
  await pressByText(renderer, '选择 CSV 文件');
}

describe('BillTransfer 页面（issue #55）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    notifySpy = jest.spyOn(billRefreshBus, 'notify');
    mockGetDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [PICKED_ASSET],
    });
    mockPreviewBillImport.mockResolvedValue(PREVIEW_DATA);
    mockImportBills.mockResolvedValue(IMPORT_RESULT);
    mockExportBills.mockResolvedValue({
      uri: 'file:///cache/bills.csv',
      filename: 'bills-2026.csv',
      mimeType: 'text/csv',
      count: 12,
    });
    mockIsSharingAvailable.mockResolvedValue(true);
    mockShareAsync.mockResolvedValue(undefined);
    mockClearCaches.mockResolvedValue(undefined);
  });

  afterEach(() => {
    notifySpy.mockRestore();
  });

  it('a) 选择 CSV 后调用 previewBillImport 并渲染映射、统计与未识别列', async () => {
    const renderer = await renderPage();
    expect(hasText(renderer, '当前账本：家庭账本')).toBe(true);

    await pickFileAndPreview(renderer);

    expect(mockGetDocumentAsync).toHaveBeenCalledWith({
      type: ['text/csv', 'text/comma-separated-values', 'text/plain', 'application/vnd.ms-excel'],
      copyToCacheDirectory: true,
      multiple: false,
    });
    expect(mockPreviewBillImport).toHaveBeenCalledTimes(1);
    expect(mockPreviewBillImport).toHaveBeenCalledWith({
      file: { uri: PICKED_ASSET.uri, name: PICKED_ASSET.name, type: 'text/csv' },
      bookId: 3,
    });
    expect(hasText(renderer, '共 8 行，有效 7 行，无效 1 行')).toBe(true);
    expect(hasText(renderer, '账目名称 → 分类')).toBe(true);
    expect(hasText(renderer, '备注 → 备注')).toBe(true);
    expect(hasText(renderer, '未识别的列：额外列')).toBe(true);
    expect(hasText(renderer, '第 3 行：金额格式错误')).toBe(true);

    await act(async () => { renderer.unmount(); });
  });

  it('b) 修改映射后点「更新预览」携带新 mapping 再次请求并回填', async () => {
    const updatedPreview: ImportPreviewData = {
      ...PREVIEW_DATA,
      mapping: { ...PREVIEW_DATA.mapping, type_name: '分类2' },
    };
    mockPreviewBillImport
      .mockResolvedValueOnce(PREVIEW_DATA)
      .mockResolvedValueOnce(updatedPreview);

    const renderer = await renderPage();
    await pickFileAndPreview(renderer);

    await pressByText(renderer, '账目名称 → 分类');
    await pressByText(renderer, '分类2');

    expect(mockPreviewBillImport).toHaveBeenCalledTimes(1);
    await pressByText(renderer, '更新预览');

    expect(mockPreviewBillImport).toHaveBeenCalledTimes(2);
    expect(mockPreviewBillImport).toHaveBeenLastCalledWith({
      file: { uri: PICKED_ASSET.uri, name: PICKED_ASSET.name, type: 'text/csv' },
      mapping: { ...PREVIEW_DATA.mapping, type_name: '分类2' },
      bookId: 3,
    });
    expect(hasText(renderer, '账目名称 → 分类2')).toBe(true);

    await act(async () => { renderer.unmount(); });
  });

  it('c) 开始导入调用 importBills（strategy/bookId/mapping），展示结果并刷新缓存与通知', async () => {
    const renderer = await renderPage();
    await pickFileAndPreview(renderer);

    await pressByText(renderer, '跳过重复');
    await pressByText(renderer, '开始导入');

    expect(mockImportBills).toHaveBeenCalledTimes(1);
    expect(mockImportBills).toHaveBeenCalledWith({
      file: { uri: PICKED_ASSET.uri, name: PICKED_ASSET.name, type: 'text/csv' },
      mapping: PREVIEW_DATA.mapping,
      strategy: 'skip',
      bookId: 3,
    });
    expect(hasText(renderer, '共 8 行：成功导入 5 条，更新 1 条，跳过 1 条，失败 1 行')).toBe(true);
    expect(hasText(renderer, '第 6 行：日期格式错误')).toBe(true);
    expect(hasText(renderer, '第 2 行：重复账单')).toBe(true);
    expect(mockClearCaches).toHaveBeenCalledTimes(1);
    expect(notifySpy).toHaveBeenCalledTimes(1);

    await act(async () => { renderer.unmount(); });
  });

  it('d) 导出：非法日期只提示不发请求；合法参数调用 exportBills 并分享文件', async () => {
    const renderer = await renderPage();

    await pressByText(renderer, '导出', 'first');
    await changeInput(renderer, '开始日期 YYYY-MM-DD', '2026-02-30');
    await changeInput(renderer, '结束日期 YYYY-MM-DD', '2026-03-01');

    await pressByText(renderer, '导出', 'last');
    expect(mockExportBills).not.toHaveBeenCalled();
    expect(mockShareAsync).not.toHaveBeenCalled();
    expect(hasText(renderer, '日期格式应为 YYYY-MM-DD')).toBe(true);

    await changeInput(renderer, '开始日期 YYYY-MM-DD', '2026-02-01');
    await changeInput(renderer, '结束日期 YYYY-MM-DD', '2026-02-28');
    await pressByText(renderer, '导出', 'last');

    expect(mockExportBills).toHaveBeenCalledTimes(1);
    expect(mockExportBills).toHaveBeenCalledWith({
      format: 'csv',
      start: '2026-02-01',
      end: '2026-02-28',
      book_id: 3,
    });
    expect(mockIsSharingAvailable).toHaveBeenCalledTimes(1);
    expect(mockShareAsync).toHaveBeenCalledWith('file:///cache/bills.csv', {
      mimeType: 'text/csv',
      dialogTitle: '导出账单',
      UTI: 'public.comma-separated-values-text',
    });
    expect(hasText(renderer, '已导出：bills-2026.csv')).toBe(true);

    await act(async () => { renderer.unmount(); });
  });
});
