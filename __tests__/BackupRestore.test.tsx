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
  writeAsStringAsync: jest.fn(),
  readAsStringAsync: jest.fn(),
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

jest.mock('../services/backup', () => ({
  exportBackup: jest.fn(),
  restoreBackup: jest.fn(),
}));

const mockRefreshBooks = jest.fn(async () => []);
jest.mock('../context/BookContext', () => ({
  useBook: () => ({
    refreshBooks: mockRefreshBooks,
  }),
}));

const mockRefreshCategories = jest.fn(async () => undefined);
jest.mock('../context/CategoryContext', () => ({
  useCategory: () => ({
    refreshCategories: mockRefreshCategories,
  }),
}));

jest.mock('../utils/storage', () => ({
  clearAllUserBillMonthCaches: jest.fn(async () => undefined),
  clearUserCategoriesCache: jest.fn(async () => undefined),
  clearAllBudgetCaches: jest.fn(async () => undefined),
  getActiveAccount: jest.fn(async () => 'tester'),
}));

import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system/legacy';
import BackupRestore from '../pages/BackupRestore';
import { exportBackup, restoreBackup } from '../services/backup';
import type { BackupPayload, RestoreSummary } from '../types/backup';
import { billRefreshBus } from '../utils/refreshBus';
import {
  clearAllBudgetCaches,
  clearAllUserBillMonthCaches,
  clearUserCategoriesCache,
  getActiveAccount,
} from '../utils/storage';

const mockGetDocumentAsync = DocumentPicker.getDocumentAsync as jest.Mock;
const mockShareAsync = Sharing.shareAsync as jest.Mock;
const mockIsSharingAvailable = Sharing.isAvailableAsync as jest.Mock;
const mockWriteAsStringAsync = (FileSystem as any).writeAsStringAsync as jest.Mock;
const mockReadAsStringAsync = (FileSystem as any).readAsStringAsync as jest.Mock;
const mockExportBackup = exportBackup as jest.Mock;
const mockRestoreBackup = restoreBackup as jest.Mock;
const mockClearBillCaches = clearAllUserBillMonthCaches as jest.Mock;
const mockClearCategoriesCache = clearUserCategoriesCache as jest.Mock;
const mockClearBudgetCaches = clearAllBudgetCaches as jest.Mock;
const mockGetActiveAccount = getActiveAccount as jest.Mock;

const PICKED_ASSET = {
  uri: 'file:///cache/kaikaio-backup.json',
  name: 'kaikaio-backup.json',
  mimeType: 'application/json',
};

const PAYLOAD: BackupPayload = {
  format: 'kaikaio-booking-backup',
  version: 1,
  exportedAt: '2026-12-30 15:03:52',
  data: {
    books: [{ name: '家庭账本' }],
    types: [{ name: '餐饮', type: 1 }],
    bills: [
      {
        book_name: '家庭账本',
        date: '2026-12-01',
        amount: 25.5,
        pay_type: 1,
        type_name: '餐饮',
        remark: '午饭',
      },
      {
        book_name: '家庭账本',
        date: '2026-12-02',
        amount: 30,
        pay_type: 1,
        type_name: '交通',
        remark: '地铁',
      },
    ],
    budgets: [{ book_name: '家庭账本', scope: 'month', category_name: '餐饮', amount: 1000 }],
    budget_monthly: [],
    config_sync: [],
  },
};

const RESTORE_SUMMARY: RestoreSummary = {
  books: { created: 1 },
  types: { created: 1 },
  bills: { total: 2, restored: 2, updated: 0, skipped: 0, invalid: 0 },
  budgets: { restored: 1, updated: 0, skipped: 0, invalid: 0 },
  budget_monthly: { restored: 0, updated: 0, skipped: 0, invalid: 0 },
  config_sync: { restored: 0, updated: 0, skipped: 0, invalid: 0 },
  errors: [],
  errorCount: 0,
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
    renderer = TestRenderer.create(<BackupRestore />);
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

function hasText(renderer: TestRenderer.ReactTestRenderer, text: string): boolean {
  return (
    renderer.root.findAll(
      (n: any) => n.props && childrenText(n.props.children).includes(text)
    ).length > 0
  );
}

async function pickValidBackup(renderer: TestRenderer.ReactTestRenderer) {
  mockGetDocumentAsync.mockResolvedValue({ canceled: false, assets: [PICKED_ASSET] });
  mockReadAsStringAsync.mockResolvedValue(JSON.stringify(PAYLOAD));
  await pressByText(renderer, '选择备份文件');
}

describe('BackupRestore 页面（issue #56）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    notifySpy = jest.spyOn(billRefreshBus, 'notify');
    mockGetDocumentAsync.mockResolvedValue({ canceled: false, assets: [PICKED_ASSET] });
    mockReadAsStringAsync.mockResolvedValue(JSON.stringify(PAYLOAD));
    mockWriteAsStringAsync.mockResolvedValue(undefined);
    mockIsSharingAvailable.mockResolvedValue(true);
    mockShareAsync.mockResolvedValue(undefined);
    mockExportBackup.mockResolvedValue(PAYLOAD);
    mockRestoreBackup.mockResolvedValue(RESTORE_SUMMARY);
    mockClearBillCaches.mockResolvedValue(undefined);
    mockClearCategoriesCache.mockResolvedValue(undefined);
    mockClearBudgetCaches.mockResolvedValue(undefined);
    mockGetActiveAccount.mockResolvedValue('tester');
  });

  afterEach(() => {
    notifySpy.mockRestore();
  });

  it('1) 导出成功：写入缓存文件、分享并展示文件名与汇总', async () => {
    const renderer = await renderPage();

    await pressByText(renderer, '导出备份文件');

    expect(mockExportBackup).toHaveBeenCalledTimes(1);
    expect(mockWriteAsStringAsync).toHaveBeenCalledTimes(1);
    const [targetUri, content] = mockWriteAsStringAsync.mock.calls[0];
    expect(content).toBe(JSON.stringify(PAYLOAD));
    expect(targetUri).toMatch(
      /^file:\/\/\/cache\/kaikaio-backup-\d{8}-\d{6}\.json$/
    );
    expect(mockShareAsync).toHaveBeenCalledWith(targetUri, {
      mimeType: 'application/json',
      dialogTitle: '导出数据备份',
      UTI: 'public.json',
    });
    const filename = targetUri.slice('file:///cache/'.length);
    expect(hasText(renderer, filename)).toBe(true);
    expect(hasText(renderer, '备份导出时间：2026-12-30 15:03:52')).toBe(true);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('2) 导出失败：页面展示错误文案', async () => {
    mockExportBackup.mockRejectedValueOnce(new Error('导出接口失败'));
    const renderer = await renderPage();

    await pressByText(renderer, '导出备份文件');

    expect(hasText(renderer, '导出接口失败')).toBe(true);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('3) 选择备份文件成功：展示预览摘要', async () => {
    const renderer = await renderPage();

    await pickValidBackup(renderer);

    expect(mockGetDocumentAsync).toHaveBeenCalledWith({
      type: ['application/json', 'text/json', 'text/plain'],
      copyToCacheDirectory: true,
      multiple: false,
    });
    expect(hasText(renderer, 'kaikaio-backup.json')).toBe(true);
    expect(hasText(renderer, '备份导出时间：2026-12-30 15:03:52')).toBe(true);
    expect(
      hasText(
        renderer,
        '账本 1 个 · 分类 1 个 · 账单 2 条 · 预算 1 条 · 月度预算 0 条 · 配置同步 0 条'
      )
    ).toBe(true);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('4) 选择文件为非法 JSON：出现解析错误且开始恢复不可用', async () => {
    mockReadAsStringAsync.mockResolvedValueOnce('{not-json');
    const renderer = await renderPage();

    await pressByText(renderer, '选择备份文件');

    expect(hasText(renderer, '文件不是有效的 JSON 备份文件')).toBe(true);
    const startButtons = collectExactPressables(renderer, '开始恢复');
    expect(startButtons.length).toBeGreaterThan(0);
    expect(startButtons.every((node: any) => node.props.disabled === true)).toBe(true);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('5) 恢复流程：确认后调用接口、清理缓存、刷新并展示结果', async () => {
    const renderer = await renderPage();
    await pickValidBackup(renderer);

    await pressByText(renderer, '开始恢复');
    expect(hasText(renderer, '确认要从该备份恢复数据吗？')).toBe(true);
    expect(mockRestoreBackup).not.toHaveBeenCalled();

    await pressByText(renderer, '确认恢复');

    expect(mockRestoreBackup).toHaveBeenCalledTimes(1);
    expect(mockRestoreBackup).toHaveBeenCalledWith(PAYLOAD, 'skip');
    expect(mockClearBillCaches).toHaveBeenCalledTimes(1);
    expect(mockGetActiveAccount).toHaveBeenCalledTimes(1);
    expect(mockClearCategoriesCache).toHaveBeenCalledWith('tester');
    expect(mockClearBudgetCaches).toHaveBeenCalledTimes(1);
    expect(mockRefreshBooks).toHaveBeenCalledTimes(1);
    expect(mockRefreshCategories).toHaveBeenCalledTimes(1);
    expect(notifySpy).toHaveBeenCalledTimes(1);
    expect(hasText(renderer, '恢复结果')).toBe(true);
    expect(hasText(renderer, '账本新增 1 个，分类新增 1 个')).toBe(true);
    expect(hasText(renderer, '账单 共 2 条：恢复 2、更新 0、跳过 0、无效 0')).toBe(true);
    expect(hasText(renderer, '本地缓存已清理，数据已刷新')).toBe(true);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('6) 切换覆盖策略后恢复：传入 overwrite 并展示警示文案', async () => {
    const renderer = await renderPage();
    await pickValidBackup(renderer);

    await pressByText(renderer, '覆盖已有');
    expect(hasText(renderer, '覆盖策略会用备份内容替换同一条记录，请谨慎选择。')).toBe(true);

    await pressByText(renderer, '开始恢复');
    expect(hasText(renderer, '当前策略：覆盖已有')).toBe(true);

    await pressByText(renderer, '确认恢复');

    expect(mockRestoreBackup).toHaveBeenCalledWith(PAYLOAD, 'overwrite');

    await act(async () => {
      renderer.unmount();
    });
  });

  it('7) 恢复失败：展示错误文案且保留提示', async () => {
    mockRestoreBackup.mockRejectedValueOnce(new Error('恢复接口失败'));
    const renderer = await renderPage();
    await pickValidBackup(renderer);

    await pressByText(renderer, '开始恢复');
    await pressByText(renderer, '确认恢复');

    expect(hasText(renderer, '恢复接口失败')).toBe(true);
    expect(hasText(renderer, '确认要从该备份恢复数据吗？')).toBe(true);

    await act(async () => {
      renderer.unmount();
    });
  });
});
