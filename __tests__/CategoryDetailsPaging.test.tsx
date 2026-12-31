import React from 'react';
import { FlatList } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

// 在启用 fake timers 前保存真实的 setImmediate，避免冲刷段被假定时器挂起
const realSetImmediate = setImmediate;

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
    });
  return { __esModule: true, default: BillGroupItem };
});

jest.mock('../components/BillForm', () => {
  const R = jest.requireActual('react');
  const BillForm = R.forwardRef(() => null);
  return { __esModule: true, default: BillForm };
});

// getCategoryIcon 必须保持引用稳定：页面里的 transformDailyBills useCallback 依赖它，
// 每次渲染都新建函数会导致 fetchBills 变化、useEffect 反复触发请求。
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
import { fetchMonthBillsPaged } from '../services/bill';
import type { BillDetail, DailyBill } from '../types/bill';

const mockFetchMonthBillsPaged = fetchMonthBillsPaged as jest.Mock;

const TYPE_ID = 3;

const navigation = {
  goBack: jest.fn(),
} as any;

const route = {
  key: 'CategoryDetails-test',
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

async function flush() {
  await act(async () => {
    await new Promise(resolve => realSetImmediate(resolve));
    jest.runAllTimers();
  });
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

describe('CategoryDetails 分页拉取（issue #45）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: new Date(2026, 11, 28, 10, 0, 0) });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('超过一页时一次拉全并正确展示合并后的分组', async () => {
    // fetchMonthBillsPaged 内部已翻页并用 mergeDailyBillPages 合并跨页同日期分组
    mockFetchMonthBillsPaged.mockResolvedValueOnce({
      list: [
        makeDay('2026-12-20', [
          makeBill({ id: 1, amount: 10 }),
          makeBill({ id: 2, amount: 20 }),
        ]),
        makeDay('2026-12-19', [
          makeBill({ id: 3, amount: 30 }),
          makeBill({ id: 4, amount: 40 }),
        ]),
        makeDay('2026-12-18', [makeBill({ id: 5, amount: 50 })]),
      ],
      totalExpense: 150,
      totalIncome: 0,
      totalPage: 2,
    });

    const renderer = await renderDetails();

    expect(mockFetchMonthBillsPaged).toHaveBeenCalledTimes(1);
    expect(mockFetchMonthBillsPaged).toHaveBeenCalledWith(
      {
        start: '2026-12-01 00:00:00',
        end: '2026-12-31 23:59:59',
        orderBy: 'DESC',
        type_id: TYPE_ID,
        book_id: 0,
      },
      expect.any(AbortSignal)
    );

    const day20 = renderer.root.findByProps({ testID: 'group-2026-12-20' });
    const day19 = renderer.root.findByProps({ testID: 'group-2026-12-19' });
    const day18 = renderer.root.findByProps({ testID: 'group-2026-12-18' });

    expect(day20.props.item.items).toHaveLength(2);
    expect(day19.props.item.items).toHaveLength(2);
    expect(day18.props.item.items).toHaveLength(1);

    await act(async () => { renderer.unmount(); });
  });

  it('汇总由展示数据计算，而不是直接采用服务端 summary', async () => {
    mockFetchMonthBillsPaged.mockResolvedValueOnce({
      list: [
        makeDay('2026-12-20', [
          makeBill({ id: 1, amount: 100, pay_type: 1 }),
          makeBill({ id: 2, amount: 50, pay_type: 1 }),
          makeBill({ id: 3, amount: 20, pay_type: 2 }),
        ]),
        makeDay('2026-12-19', [makeBill({ id: 4, amount: 30, pay_type: 2 })]),
      ],
      totalExpense: 99999,
      totalIncome: 88888,
      totalPage: 1,
    });

    const renderer = await renderDetails();

    expect(hasText(renderer, '¥150.00')).toBe(true);
    expect(hasText(renderer, '¥50.00')).toBe(true);
    expect(hasText(renderer, '¥99999.00')).toBe(false);
    expect(hasText(renderer, '¥88888.00')).toBe(false);

    await act(async () => { renderer.unmount(); });
  });

  it('请求失败时保留原有数据与汇总且不崩溃', async () => {
    mockFetchMonthBillsPaged.mockResolvedValueOnce({
      list: [
        makeDay('2026-12-20', [makeBill({ id: 1, amount: 66, pay_type: 1 })]),
      ],
      totalExpense: 66,
      totalIncome: 0,
      totalPage: 1,
    });

    const renderer = await renderDetails();
    expect(renderer.root.findByProps({ testID: 'group-2026-12-20' })).toBeTruthy();
    expect(hasText(renderer, '¥66.00')).toBe(true);

    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockFetchMonthBillsPaged.mockRejectedValueOnce(new Error('NETWORK_FAIL'));

    const flatList = renderer.root.findByType(FlatList);
    await act(async () => {
      await flatList.props.onRefresh();
    });
    await flush();

    expect(mockFetchMonthBillsPaged).toHaveBeenCalledTimes(2);
    expect(consoleErrorSpy).toHaveBeenCalled();
    expect(renderer.root.findByProps({ testID: 'group-2026-12-20' })).toBeTruthy();
    expect(hasText(renderer, '¥66.00')).toBe(true);

    consoleErrorSpy.mockRestore();
    await act(async () => { renderer.unmount(); });
  });
});
