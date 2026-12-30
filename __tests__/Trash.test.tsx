import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

// Modal mock：透传 children，visible=false 时不渲染
jest.mock('react-native/Libraries/Modal/Modal', () => {
  const R = jest.requireActual('react');
  const Modal = (props: any) =>
    props.visible === false
      ? null
      : R.createElement('View', null, props.children);
  return { __esModule: true, default: Modal };
});

jest.mock('react-native/Libraries/Alert/Alert', () => ({
  __esModule: true,
  default: {
    alert: (...args: any[]) => {
      (global as any).__lastAlert = args;
    },
  },
}));

jest.mock('react-native-vector-icons/MaterialIcons', () => {
  const R = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return (props: any) => R.createElement(View, props);
});

jest.mock('../request', () => {
  class ApiBusinessError extends Error {
    code: number;
    data?: any;
    constructor(code: number, message: string, data?: any) {
      super(message);
      this.name = 'ApiBusinessError';
      this.code = code;
      this.data = data;
    }
  }
  const getApiBusinessErrorCode = (error: any) =>
    error && error.name === 'ApiBusinessError' && typeof error.code === 'number'
      ? error.code
      : null;
  return { __esModule: true, default: jest.fn(), ApiBusinessError, getApiBusinessErrorCode };
});

jest.mock('../services/bill', () => ({
  TRASH_PAGE_SIZE: 20,
  getTrashList: jest.fn(),
  restoreBill: jest.fn(),
  purgeBill: jest.fn(),
}));

import { ApiBusinessError } from '../request';
import Trash from '../pages/Trash';
import {
  getTrashList,
  restoreBill,
  purgeBill,
} from '../services/bill';
import type { TrashBill } from '../types/bill';
import { billRefreshBus } from '../utils/refreshBus';
import { formatTrashTime } from '../utils/trash';

const mockGetTrashList = getTrashList as jest.Mock;
const mockRestoreBill = restoreBill as jest.Mock;
const mockPurgeBill = purgeBill as jest.Mock;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function formatLocalTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// 5 小时前删除 → 剩余天数向上取整为 30 天（保留 30 天）
const NOW = Date.now();
const DELETED_AT = formatLocalTime(NOW - 5 * HOUR_MS);
const EXPIRE_AT = formatLocalTime(NOW - 5 * HOUR_MS + 30 * DAY_MS);

const BILL_A: TrashBill = {
  id: 101,
  book_id: 0,
  pay_type: 1,
  amount: 25.5,
  date: '2026-12-20 12:00:00',
  type_id: 3,
  type_name: '餐饮',
  remark: '午饭',
  version: 2,
  deleted_at: DELETED_AT,
  expire_at: EXPIRE_AT,
};

const BILL_B: TrashBill = {
  id: 102,
  book_id: 0,
  pay_type: 2,
  amount: 300,
  date: '2026-12-18 12:00:00',
  type_id: 5,
  type_name: '工资',
  remark: '',
  version: 1,
  deleted_at: DELETED_AT,
  expire_at: EXPIRE_AT,
};

let trashItems: TrashBill[] = [];
let notifySpy: jest.SpyInstance;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise(resolve => setImmediate(resolve));
  });
}

async function renderTrash() {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<Trash />);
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

function collectPressablesByText(renderer: TestRenderer.ReactTestRenderer, label: string) {
  const textNodes = renderer.root.findAll(
    (n: any) => n.props && childrenText(n.props.children).includes(label)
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

function pressByText(
  renderer: TestRenderer.ReactTestRenderer,
  label: string,
  which: 'first' | 'last' = 'first'
) {
  const pressables = collectPressablesByText(renderer, label).filter(
    node => typeof node.props?.onPress === 'function'
  );
  if (pressables.length === 0) {
    throw new Error(`No pressable found for text: ${label}`);
  }
  const target = which === 'last' ? pressables[pressables.length - 1] : pressables[0];
  target.props.onPress();
}

function hasText(renderer: TestRenderer.ReactTestRenderer, label: string): boolean {
  return (
    renderer.root.findAll(
      (n: any) => n.props && childrenText(n.props.children).includes(label)
    ).length > 0
  );
}

describe('回收站页面（issue #30）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    trashItems = [BILL_A, BILL_B];
    notifySpy = jest.spyOn(billRefreshBus, 'notify');
    (global as any).__lastAlert = undefined;

    mockGetTrashList.mockImplementation(async () => ({
      total: trashItems.length,
      totalPage: 1,
      list: trashItems,
    }));
    mockRestoreBill.mockImplementation(async (id: number) => {
      trashItems = trashItems.filter(bill => bill.id !== id);
      return { ...BILL_A, id, version: BILL_A.version + 1, deleted_at: null };
    });
    mockPurgeBill.mockImplementation(async (id: number) => {
      trashItems = trashItems.filter(bill => bill.id !== id);
    });
  });

  afterEach(() => {
    notifySpy.mockRestore();
  });

  it('展示已删账单、金额、删除时间与剩余天数，并按当前账本请求 trashList', async () => {
    const renderer = await renderTrash();

    expect(mockGetTrashList).toHaveBeenCalledWith({
      page: 1,
      page_size: 20,
      book_id: 0,
    });
    expect(hasText(renderer, '餐饮')).toBe(true);
    expect(hasText(renderer, '-¥25.50')).toBe(true);
    expect(hasText(renderer, '+¥300.00')).toBe(true);
    expect(hasText(renderer, '午饭')).toBe(true);
    expect(hasText(renderer, '已删除的账单保留 30 天')).toBe(true);
    expect(hasText(renderer, '当前账本：默认账本')).toBe(true);
    expect(hasText(renderer, '账单日期：2026-12-20')).toBe(true);
    expect(hasText(renderer, `删除时间：${formatTrashTime(DELETED_AT)}`)).toBe(true);
    expect(hasText(renderer, '剩余 30 天')).toBe(true);
    expect(hasText(renderer, '恢复')).toBe(true);
    expect(hasText(renderer, '彻底删除')).toBe(true);

    await act(async () => { renderer.unmount(); });
  });

  it('点击「恢复」调用 restore 接口并刷新列表与账单列表', async () => {
    const renderer = await renderTrash();

    act(() => { pressByText(renderer, '恢复', 'first'); });
    await flush();

    expect(mockRestoreBill).toHaveBeenCalledTimes(1);
    expect(mockRestoreBill).toHaveBeenCalledWith(101, 2);
    expect(notifySpy).toHaveBeenCalledTimes(1);
    expect((global as any).__lastAlert).toEqual(['提示', '账单已恢复']);
    // 恢复后重新拉取回收站，已恢复账单从列表消失
    expect(mockGetTrashList).toHaveBeenCalledTimes(2);
    expect(hasText(renderer, '餐饮')).toBe(false);
    expect(hasText(renderer, '工资')).toBe(true);

    await act(async () => { renderer.unmount(); });
  });

  it('「彻底删除」需二次确认，确认后才调用 purge 接口', async () => {
    const renderer = await renderTrash();

    act(() => { pressByText(renderer, '彻底删除', 'first'); });
    await flush();

    expect(mockPurgeBill).not.toHaveBeenCalled();
    expect(hasText(renderer, '确定彻底删除「餐饮 ¥25.50」吗？彻底删除后无法恢复。')).toBe(true);

    act(() => { pressByText(renderer, '彻底删除', 'last'); });
    await flush();

    expect(mockPurgeBill).toHaveBeenCalledTimes(1);
    expect(mockPurgeBill).toHaveBeenCalledWith(101);
    expect((global as any).__lastAlert).toEqual(['提示', '账单已彻底删除']);
    expect(mockGetTrashList).toHaveBeenCalledTimes(2);
    expect(hasText(renderer, '餐饮')).toBe(false);

    await act(async () => { renderer.unmount(); });
  });

  it('取消「彻底删除」确认时不调用 purge 接口', async () => {
    const renderer = await renderTrash();

    act(() => { pressByText(renderer, '彻底删除', 'first'); });
    await flush();
    expect(hasText(renderer, '彻底删除后无法恢复')).toBe(true);

    act(() => { pressByText(renderer, '取消', 'last'); });
    await flush();

    expect(mockPurgeBill).not.toHaveBeenCalled();
    expect(hasText(renderer, '彻底删除后无法恢复')).toBe(false);

    await act(async () => { renderer.unmount(); });
  });

  it('恢复返回 410（超过保留期）时提示服务端文案并刷新列表', async () => {
    mockRestoreBill.mockRejectedValueOnce(
      new ApiBusinessError(410, '账单已超过30天保留期，无法恢复')
    );
    const renderer = await renderTrash();

    act(() => { pressByText(renderer, '恢复', 'first'); });
    await flush();

    expect((global as any).__lastAlert).toEqual(['提示', '账单已超过30天保留期，无法恢复']);
    expect(notifySpy).not.toHaveBeenCalled();
    expect(mockGetTrashList).toHaveBeenCalledTimes(2);

    await act(async () => { renderer.unmount(); });
  });

  it('恢复返回 404（不存在/无权）时提示并刷新列表', async () => {
    mockRestoreBill.mockRejectedValueOnce(new ApiBusinessError(404, '记录不存在或无权恢复'));
    const renderer = await renderTrash();

    act(() => { pressByText(renderer, '恢复', 'first'); });
    await flush();

    expect((global as any).__lastAlert).toEqual(['提示', '记录不存在或无权恢复']);
    expect(mockGetTrashList).toHaveBeenCalledTimes(2);

    await act(async () => { renderer.unmount(); });
  });

  it('彻底删除返回 400（仅回收站中账单可彻底删除）时提示并刷新列表', async () => {
    mockPurgeBill.mockRejectedValueOnce(new ApiBusinessError(400, '仅回收站中的账单可彻底删除'));
    const renderer = await renderTrash();

    act(() => { pressByText(renderer, '彻底删除', 'first'); });
    await flush();
    act(() => { pressByText(renderer, '彻底删除', 'last'); });
    await flush();

    expect((global as any).__lastAlert).toEqual(['提示', '仅回收站中的账单可彻底删除']);
    expect(mockGetTrashList).toHaveBeenCalledTimes(2);

    await act(async () => { renderer.unmount(); });
  });

  it('空回收站展示空状态', async () => {
    trashItems = [];
    const renderer = await renderTrash();

    expect(hasText(renderer, '回收站暂无已删除账单')).toBe(true);

    await act(async () => { renderer.unmount(); });
  });

  it('支持加载更多分页数据', async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => ({
      ...BILL_A,
      id: index + 1,
      type_name: `类型${index + 1}`,
    }));
    const secondPage = Array.from({ length: 5 }, (_, index) => ({
      ...BILL_A,
      id: index + 21,
      type_name: `类型${index + 21}`,
    }));
    mockGetTrashList
      .mockResolvedValueOnce({ total: 25, totalPage: 2, list: firstPage })
      .mockResolvedValueOnce({ total: 25, totalPage: 2, list: secondPage });

    const renderer = await renderTrash();

    expect(hasText(renderer, '加载更多（已显示 20 / 25）')).toBe(true);

    act(() => { pressByText(renderer, '加载更多'); });
    await flush();

    expect(mockGetTrashList).toHaveBeenLastCalledWith({
      page: 2,
      page_size: 20,
      book_id: 0,
    });
    expect(hasText(renderer, '类型21')).toBe(true);
    expect(hasText(renderer, '加载更多（已显示 20 / 25）')).toBe(false);

    await act(async () => { renderer.unmount(); });
  });

  it('加载失败展示错误并可重试', async () => {
    mockGetTrashList.mockRejectedValueOnce(new Error('NETWORK_UNAVAILABLE'));
    const renderer = await renderTrash();

    expect(hasText(renderer, '网络不可用，请检查网络后重试')).toBe(true);

    act(() => { pressByText(renderer, '重试'); });
    await flush();

    expect(hasText(renderer, '餐饮')).toBe(true);

    await act(async () => { renderer.unmount(); });
  });
});
