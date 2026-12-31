import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';

// 在启用 fake timers 前保存真实的 setImmediate，避免冲刷段被假定时器挂起
const realSetImmediate = setImmediate;

jest.mock('react-native/Libraries/Alert/Alert', () => ({
  __esModule: true,
  default: {
    alert: (...args: any[]) => {
      const g = global as any;
      g.__cdAlerts = g.__cdAlerts || [];
      g.__cdAlerts.push(args);
    },
  },
}));

jest.mock('react-native-vector-icons/MaterialIcons', () => {
  const R = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return (props: any) => R.createElement(View, props);
});

jest.mock('@expo/vector-icons', () => {
  const R = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    MaterialIcons: (props: any) => R.createElement(View, props),
  };
});

jest.mock('@/components/CategoryIcon', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('@/components/MonthSelector', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('../components/BillGroupItem', () => {
  const R = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  const BillGroupItem = (props: any) =>
    R.createElement(View, {
      testID: 'group-' + props.item.date,
      item: props.item,
      onDelete: props.onDelete,
      onDeleteServer: props.onDeleteServer,
      onEdit: props.onEdit,
      onRetry: props.onRetry,
    });
  return { __esModule: true, default: BillGroupItem };
});

jest.mock('../components/BillForm', () => {
  const R = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  const BillForm = R.forwardRef((props: any, ref: any) => {
    if (ref) {
      ref.current = { open: () => {} };
    }
    return R.createElement(View, { testID: 'bill-form', onSubmit: props.onSubmit });
  });
  return { __esModule: true, default: BillForm };
});

jest.mock('../components/BillConflictDialog', () => {
  const R = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  const BillConflictDialog = (props: any) =>
    R.createElement(View, {
      testID: 'conflict-dialog',
      visible: props.visible,
      actionLabel: props.actionLabel,
      localSummary: props.localSummary,
      current: props.current,
      onUseServer: props.onUseServer,
      onOverride: props.onOverride,
    });
  return { __esModule: true, default: BillConflictDialog };
});

const mockCategoryCtx = {
  getCategoryItem: () => undefined,
  getCategoryIcon: () => 'food',
  categories: [],
};
const mockBookCtx = { currentBookId: 0 };

jest.mock('../context/CategoryContext', () => ({
  useCategory: () => mockCategoryCtx,
}));

jest.mock('../context/BookContext', () => ({
  useBook: () => mockBookCtx,
}));

jest.mock('../services/bill', () => ({
  fetchMonthBillsPaged: jest.fn(),
  deleteBill: jest.fn(),
  updateBill: jest.fn(),
  addBill: jest.fn(),
}));

import CategoryDetails from '../pages/CategoryDetails';
import { fetchMonthBillsPaged, deleteBill, updateBill, addBill } from '../services/bill';
import type { BillDetail, DailyBill } from '../types/bill';

const mockFetchMonthBillsPaged = fetchMonthBillsPaged as jest.Mock;
const mockDeleteBill = deleteBill as jest.Mock;
const mockUpdateBill = updateBill as jest.Mock;
const mockAddBill = addBill as jest.Mock;

const TYPE_ID = 3;
const ACCOUNT = 'acc_category_offline';

const navigation = {
  goBack: jest.fn(),
} as any;

const route = {
  key: 'CategoryDetails-offline-test',
  name: 'CategoryDetails',
  params: { type_id: TYPE_ID, type_name: '餐饮', pay_type: 1 },
} as any;

function makeBill(overrides: Partial<BillDetail> & { id: number }): BillDetail {
  return {
    pay_type: 1,
    amount: 10,
    date: '2026-12-20 12:00:00',
    type_id: TYPE_ID,
    type_name: '餐饮',
    remark: '',
    create_time: '2026-12-20 12:00:00',
    ...overrides,
  };
}

function makeDay(date: string, bills: BillDetail[]): DailyBill {
  return { date, bills };
}

function billsResponse(list: DailyBill[]) {
  return { list, totalExpense: 0, totalIncome: 0, totalPage: 1 };
}

function getAlerts(): any[][] {
  return ((global as any).__cdAlerts as any[][]) || [];
}

function hasAlertMatching(label: string): boolean {
  return getAlerts().some(args => args.some(arg => typeof arg === 'string' && arg.includes(label)));
}

async function seedAccount() {
  await AsyncStorage.setItem('active_account', ACCOUNT);
}

async function readOfflineOps(): Promise<any[]> {
  const raw = await AsyncStorage.getItem(`offline_ops_user:${ACCOUNT}`);
  return raw ? JSON.parse(raw) : [];
}

async function flush() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise(resolve => realSetImmediate(resolve));
      jest.runAllTimers();
    });
  }
}

async function renderDetails() {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<CategoryDetails navigation={navigation} route={route} />);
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

function hasText(renderer: TestRenderer.ReactTestRenderer, label: string): boolean {
  return (
    renderer.root.findAll(
      (n: any) => n.props && childrenText(n.props.children).includes(label)
    ).length > 0
  );
}

const editBillData = {
  amount: 88,
  category: TYPE_ID,
  categoryName: '餐饮',
  date: '2026-12-20',
  remark: '改后的备注',
  type: '1' as const,
};

async function submitEdit(
  renderer: TestRenderer.ReactTestRenderer,
  billId: number,
  billData = editBillData
) {
  const group = renderer.root.findByProps({ testID: 'group-2026-12-20' });
  await act(async () => {
    group.props.onEdit(billId);
  });
  const form = renderer.root.findByProps({ testID: 'bill-form' });
  await act(async () => {
    await form.props.onSubmit(billData);
  });
  await flush();
}

describe('CategoryDetails 离线队列（issue #66）', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    (global as any).__cdAlerts = [];
    mockFetchMonthBillsPaged.mockReset();
    mockDeleteBill.mockReset();
    mockUpdateBill.mockReset();
    mockAddBill.mockReset();
    jest.useFakeTimers({ now: new Date(2026, 11, 28, 10, 0, 0) });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('1. 断网编辑写入 update op，重启后页面叠加展示本地修改', async () => {
    await seedAccount();
    const oldBill = makeBill({ id: 1, amount: 10, version: 5, remark: '旧备注' });
    mockFetchMonthBillsPaged.mockResolvedValue(billsResponse([makeDay('2026-12-20', [oldBill])]));
    mockUpdateBill.mockRejectedValue(new Error('NETWORK_FAIL'));
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const renderer = await renderDetails();
    await submitEdit(renderer, 1);

    const ops = await readOfflineOps();
    const updateOp = ops.find(op => op.op === 'update' && op.entityId === '1');
    expect(updateOp).toBeDefined();
    expect(updateOp.payload).toMatchObject({
      amount: 88,
      type_id: TYPE_ID,
      type_name: '餐饮',
      remark: '改后的备注',
      billId: 1,
    });
    expect(updateOp.baseVersion).toBe(5);
    expect(hasAlertMatching('错误')).toBe(false);

    const group = renderer.root.findByProps({ testID: 'group-2026-12-20' });
    expect(group.props.item.items[0].amount).toBe(-88);
    expect(group.props.item.items[0].remark).toBe('改后的备注');
    expect(hasText(renderer, '¥88.00')).toBe(true);

    await act(async () => { renderer.unmount(); });

    // 模拟重启：服务端仍返回旧数据，页面应叠加 pending update
    const renderer2 = await renderDetails();
    const group2 = renderer2.root.findByProps({ testID: 'group-2026-12-20' });
    expect(group2.props.item.items[0].amount).toBe(-88);
    expect(group2.props.item.items[0].remark).toBe('改后的备注');
    expect(hasText(renderer2, '¥88.00')).toBe(true);

    await act(async () => { renderer2.unmount(); });
    consoleErrorSpy.mockRestore();
  });

  it('2. 在线编辑成功：队列清空、提示已保存并刷新为新值', async () => {
    await seedAccount();
    const oldBill = makeBill({ id: 1, amount: 10, version: 5 });
    const newBill = makeBill({ id: 1, amount: 88, version: 6, remark: '改后的备注' });
    mockFetchMonthBillsPaged
      .mockResolvedValueOnce(billsResponse([makeDay('2026-12-20', [oldBill])]))
      .mockResolvedValue(billsResponse([makeDay('2026-12-20', [newBill])]));
    mockUpdateBill.mockResolvedValue({ code: 200, msg: 'ok', data: newBill });

    const renderer = await renderDetails();
    await submitEdit(renderer, 1);

    expect(mockUpdateBill).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 1,
        amount: 88,
        remark: '改后的备注',
        base_version: 5,
      })
    );
    expect(await readOfflineOps()).toEqual([]);
    expect(hasAlertMatching('已保存')).toBe(true);

    const group = renderer.root.findByProps({ testID: 'group-2026-12-20' });
    expect(group.props.item.items[0].amount).toBe(-88);
    expect(hasText(renderer, '¥88.00')).toBe(true);

    await act(async () => { renderer.unmount(); });
  });

  it('3. 删除离线：写 delete op、乐观移除且重启后仍不显示', async () => {
    await seedAccount();
    const bill = makeBill({ id: 1, amount: 10, version: 7 });
    mockFetchMonthBillsPaged.mockResolvedValue(billsResponse([makeDay('2026-12-20', [bill])]));
    mockDeleteBill.mockRejectedValue(new Error('NETWORK_FAIL'));
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const renderer = await renderDetails();
    const group = renderer.root.findByProps({ testID: 'group-2026-12-20' });
    await act(async () => {
      await group.props.onDeleteServer(1, 7);
    });
    await flush();

    const ops = await readOfflineOps();
    const deleteOp = ops.find(op => op.op === 'delete' && op.entityId === '1');
    expect(deleteOp).toBeDefined();
    expect(deleteOp.payload.billId).toBe(1);
    expect(deleteOp.baseVersion).toBe(7);
    expect(renderer.root.findAllByProps({ testID: 'group-2026-12-20' })).toHaveLength(0);

    await act(async () => { renderer.unmount(); });

    // 重启后服务端仍返回该账单，但 pendingDeletes 应剔除它
    const renderer2 = await renderDetails();
    expect(renderer2.root.findAllByProps({ testID: 'group-2026-12-20' })).toHaveLength(0);

    await act(async () => { renderer2.unmount(); });
    consoleErrorSpy.mockRestore();
  });

  it('3b. 删除成功：队列清空并移除账单', async () => {
    await seedAccount();
    const bill = makeBill({ id: 1, amount: 10, version: 7 });
    mockFetchMonthBillsPaged
      .mockResolvedValueOnce(billsResponse([makeDay('2026-12-20', [bill])]))
      .mockResolvedValue(billsResponse([]));
    mockDeleteBill.mockResolvedValue({ code: 200, msg: 'ok', data: null });

    const renderer = await renderDetails();
    const group = renderer.root.findByProps({ testID: 'group-2026-12-20' });
    await act(async () => {
      await group.props.onDeleteServer(1, 7);
    });
    await flush();

    expect(mockDeleteBill).toHaveBeenCalledWith(1, { raw: true, baseVersion: 7 });
    expect(await readOfflineOps()).toEqual([]);
    expect(hasAlertMatching('账单已删除')).toBe(true);
    expect(renderer.root.findAllByProps({ testID: 'group-2026-12-20' })).toHaveLength(0);

    await act(async () => { renderer.unmount(); });
  });

  it('4. 409 冲突：覆盖重试以冲突版本重新同步并清空队列', async () => {
    await seedAccount();
    const oldBill = makeBill({ id: 1, amount: 10, version: 5 });
    const conflictCurrent = makeBill({ id: 1, amount: 20, version: 6, remark: '其他设备' });
    const resolvedBill = makeBill({ id: 1, amount: 88, version: 7, remark: '改后的备注' });
    mockFetchMonthBillsPaged.mockResolvedValue(
      billsResponse([makeDay('2026-12-20', [oldBill])])
    );
    mockUpdateBill
      .mockResolvedValueOnce({ code: 409, msg: 'conflict', data: { current: conflictCurrent } })
      .mockResolvedValueOnce({ code: 200, msg: 'ok', data: resolvedBill });

    const renderer = await renderDetails();
    await submitEdit(renderer, 1);

    let dialog = renderer.root.findByProps({ testID: 'conflict-dialog' });
    expect(dialog.props.visible).toBe(true);
    expect(dialog.props.current).toMatchObject({ version: 6 });
    expect(dialog.props.actionLabel).toBe('修改账单');
    let ops = await readOfflineOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].status).toBe('conflict');
    expect(hasAlertMatching('修改失败，已留在本地，稍后自动同步')).toBe(false);

    await act(async () => {
      await dialog.props.onOverride();
    });
    await flush();

    expect(mockUpdateBill).toHaveBeenCalledTimes(2);
    expect(mockUpdateBill.mock.calls[1][0].base_version).toBe(6);
    ops = await readOfflineOps();
    expect(ops).toEqual([]);
    dialog = renderer.root.findByProps({ testID: 'conflict-dialog' });
    expect(dialog.props.visible).toBe(false);

    await act(async () => { renderer.unmount(); });
  });

  it('4b. 409 冲突：选择用服务端版本移除冲突 op', async () => {
    await seedAccount();
    const oldBill = makeBill({ id: 1, amount: 10, version: 5 });
    const conflictCurrent = makeBill({ id: 1, amount: 20, version: 6 });
    mockFetchMonthBillsPaged.mockResolvedValue(
      billsResponse([makeDay('2026-12-20', [oldBill])])
    );
    mockUpdateBill.mockResolvedValue({
      code: 409,
      msg: 'conflict',
      data: { current: conflictCurrent },
    });

    const renderer = await renderDetails();
    await submitEdit(renderer, 1);

    const dialog = renderer.root.findByProps({ testID: 'conflict-dialog' });
    expect(dialog.props.visible).toBe(true);

    await act(async () => {
      await dialog.props.onUseServer();
    });
    await flush();

    expect(await readOfflineOps()).toEqual([]);
    const afterDialog = renderer.root.findByProps({ testID: 'conflict-dialog' });
    expect(afterDialog.props.visible).toBe(false);
    const group = renderer.root.findByProps({ testID: 'group-2026-12-20' });
    expect(group.props.item.items[0].amount).toBe(-10);

    await act(async () => { renderer.unmount(); });
  });

  it('5. handleRetry 重试失败本地新增并同步成功', async () => {
    await seedAccount();
    const localId = 'local_retry_1';
    const pendingDate = new Date(2026, 11, 20, 12, 0, 0).getTime();
    const pendingBill = {
      id: -1001,
      type: '餐饮',
      icon: 'food',
      remark: '离线午饭',
      amount: -25,
      typeId: TYPE_ID,
      date: String(pendingDate),
      payType: '1',
      rawAmount: 25,
      syncStatus: 'failed',
      localId,
      retryParams: {
        amount: 25,
        type_id: TYPE_ID,
        type_name: '餐饮',
        date: pendingDate,
        pay_type: 1,
        remark: '离线午饭',
        client_local_id: localId,
        book_id: 0,
      },
    };
    await AsyncStorage.setItem(`pending_bills_user:${ACCOUNT}`, JSON.stringify([pendingBill]));
    mockFetchMonthBillsPaged.mockResolvedValue(billsResponse([]));
    // 挂载自动重试先失败，保证 pending 项保留
    mockAddBill.mockRejectedValue(new Error('NETWORK_FAIL'));
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const renderer = await renderDetails();

    const group = renderer.root.findByProps({ testID: 'group-2026-12-20' });
    expect(group.props.item.items[0].localId).toBe(localId);

    mockAddBill.mockClear();
    mockAddBill.mockResolvedValue({
      code: 200,
      msg: 'ok',
      data: {
        id: 99,
        pay_type: 1,
        amount: 25,
        date: '2026-12-20 12:00:00',
        type_id: TYPE_ID,
        type_name: '餐饮',
        remark: '离线午饭',
        create_time: '2026-12-20 12:00:00',
        client_local_id: localId,
      },
    });

    await act(async () => {
      await group.props.onRetry(localId);
    });
    await flush();

    expect(mockAddBill).toHaveBeenCalledTimes(1);
    expect(mockAddBill).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 25,
        type_id: TYPE_ID,
        client_local_id: localId,
      })
    );
    expect(hasAlertMatching('此页面不支持重试同步操作')).toBe(false);
    expect(hasAlertMatching('同步成功')).toBe(true);

    const pendingRaw = await AsyncStorage.getItem(`pending_bills_user:${ACCOUNT}`);
    expect(JSON.parse(pendingRaw || '[]')).toEqual([]);

    await act(async () => { renderer.unmount(); });
    consoleErrorSpy.mockRestore();
  });
});
