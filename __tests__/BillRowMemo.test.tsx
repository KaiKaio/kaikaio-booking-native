import React from 'react';
import { StyleSheet } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { BillRowItem, BillRowActionsProvider } from '../components/BillGroupItem';
import type { BillRow, BillRowActions, SubItem } from '../components/BillGroupItem';

// 在启用 fake timers 前保存真实的 setImmediate，避免冲刷段被假定时器挂起
const realSetImmediate = setImmediate;

jest.mock('react-native-reanimated', () => {
  const ReactActual = jest.requireActual('react');
  const createAnimation = () => {
    const animation: any = {};
    animation.springify = () => animation;
    animation.damping = () => animation;
    animation.stiffness = () => animation;
    animation.duration = () => animation;
    return animation;
  };
  const AnimatedView = (props: any) => {
    const { children, ...rest } = props;
    return ReactActual.createElement('View', rest, children);
  };
  // 组件里既有 `Animated.View` 也有具名导入（LinearTransition/FadeInDown 等），
  // 且会链式调用 .springify().damping().stiffness() / .duration()，
  // 所以默认导出必须同时携带这些具名导出（挂在 Animated 上并同名导出）。
  const animations = {
    LinearTransition: createAnimation(),
    FadeIn: createAnimation(),
    FadeInDown: createAnimation(),
    FadeOut: createAnimation(),
    FadeOutDown: createAnimation(),
    useAnimatedStyle: () => ({}),
    useSharedValue: (initialValue: any) => ({ value: initialValue ?? 0 }),
    withSequence: () => 0,
    withTiming: () => 0,
    interpolateColor: jest.fn(() => 'transparent'),
  };
  const AnimatedMock: any = (props: any) => {
    const { children, ...rest } = props;
    return ReactActual.createElement('View', rest, children);
  };
  AnimatedMock.View = AnimatedView;
  Object.assign(AnimatedMock, animations);
  return {
    __esModule: true,
    default: AnimatedMock,
    ...animations,
  };
});

jest.mock('react-native-gesture-handler/ReanimatedSwipeable', () => {
  const ReactActual = jest.requireActual('react');
  const Swipeable = ReactActual.forwardRef((props: any) =>
    ReactActual.createElement('View', null, props.children)
  );
  return { __esModule: true, default: Swipeable };
});

jest.mock('../components/CategoryIcon', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('../services/bill', () => ({
  deleteBill: jest.fn(),
}));

jest.mock('../services/recurringBills', () => ({
  cleanRecurringRemark: (s: string) => s,
}));

jest.mock('../context/CategoryContext', () => ({
  useCategory: () => ({ getCategoryItem: () => null }),
}));

jest.mock('react-native-vector-icons/MaterialIcons', () => ({
  __esModule: true,
  default: () => null,
}));

// BillItem 可按用例切换：默认透传真实实现（用于渲染断言），
// 设置 global.__billItemMock 后变为计数组件并记录收到的 props（用于 memo / context 断言）。
jest.mock('../components/BillItem', () => {
  const ReactActual = jest.requireActual('react');
  const actualModule = jest.requireActual('../components/BillItem');
  const ActualBillItem = actualModule.default;
  return {
    __esModule: true,
    default: (props: any) => {
      const mockState = (global as any).__billItemMock;
      if (mockState) {
        mockState.renderCount += 1;
        mockState.lastProps = props;
        return null;
      }
      return ReactActual.createElement(ActualBillItem, props);
    },
  };
});

async function flush() {
  await act(async () => {
    await new Promise((resolve) => realSetImmediate(resolve));
    jest.runAllTimers();
  });
}

function collectText(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(collectText).join('');
  }
  return collectText(node.children);
}

function createMockState() {
  return { renderCount: 0, lastProps: undefined as any };
}

const baseItem: SubItem = {
  id: 1,
  type: '餐饮',
  icon: '🍚',
  remark: '',
  amount: -12.5,
  typeId: 1,
  date: '1703400000000',
  payType: '1',
  rawAmount: 12.5,
  localId: 'local_a',
};

const itemRow: BillRow = { kind: 'item', key: 'item:local_a', item: baseItem };

const headerRow: BillRow = {
  kind: 'header',
  key: 'header:2026-12-24',
  date: '2026-12-24',
  total: 10,
  income: 0,
};

describe('BillRowMemo', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    (global as any).__billItemMock = null;
  });

  afterEach(() => {
    jest.useRealTimers();
    (global as any).__billItemMock = null;
  });

  it('header 行渲染日期与统计文本', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<BillRowItem row={headerRow} />);
    });
    await flush();

    const text = collectText(renderer.toJSON());
    expect(text).toContain('2026-12-24');
    expect(text).toContain('支出: ￥10.00');

    await act(async () => { renderer.unmount(); });
  });

  it('item 行渲染支出金额且不带 + 号', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<BillRowItem row={itemRow} />);
    });
    await flush();

    const text = collectText(renderer.toJSON());
    expect(text).toContain('12.50');
    expect(text).not.toContain('+');

    await act(async () => { renderer.unmount(); });
  });

  it('收入行渲染带 + 号', async () => {
    const incomeRow: BillRow = {
      kind: 'item',
      key: 'item:local_income',
      item: { ...baseItem, id: 2, localId: 'local_income', payType: '2', amount: 12.5 },
    };
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<BillRowItem row={incomeRow} />);
    });
    await flush();

    const text = collectText(renderer.toJSON());
    expect(text).toContain('+');

    await act(async () => { renderer.unmount(); });
  });

  it('memo 拦截相同 props 重渲染，仅 isHighlighted 或 row 引用变化时重渲染', async () => {
    const state = createMockState();
    (global as any).__billItemMock = state;

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<BillRowItem row={itemRow} isHighlighted={false} />);
    });
    expect(state.renderCount).toBe(1);

    await act(async () => {
      renderer.update(<BillRowItem row={itemRow} isHighlighted={false} />);
    });
    expect(state.renderCount).toBe(1);

    await act(async () => {
      renderer.update(<BillRowItem row={itemRow} isHighlighted={true} />);
    });
    expect(state.renderCount).toBe(2);

    await act(async () => {
      renderer.update(
        <BillRowItem
          row={{ kind: 'item', key: 'item:local_a', item: baseItem }}
          isHighlighted={true}
        />
      );
    });
    expect(state.renderCount).toBe(3);

    await act(async () => { renderer.unmount(); });
  });

  it('actions 通过 context 下发给 BillItem', async () => {
    const state = createMockState();
    (global as any).__billItemMock = state;

    const actions: BillRowActions = {
      onDeleteSuccess: jest.fn(),
      onDelete: jest.fn(),
      onDeleteServer: jest.fn(),
      onEdit: jest.fn(),
      onRetry: jest.fn(() => Promise.resolve()),
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <BillRowActionsProvider value={actions}>
          <BillRowItem row={itemRow} />
        </BillRowActionsProvider>
      );
    });

    expect(state.renderCount).toBe(1);
    expect(state.lastProps.onDeleteSuccess).toBe(actions.onDeleteSuccess);
    expect(state.lastProps.onDelete).toBe(actions.onDelete);
    expect(state.lastProps.onDeleteServer).toBe(actions.onDeleteServer);
    expect(state.lastProps.onEdit).toBe(actions.onEdit);
    expect(state.lastProps.onRetry).toBe(actions.onRetry);

    await act(async () => { renderer.unmount(); });
  });

  it('isGroupLastRow 行向 BillItem 透传 isLast', async () => {
    const state = createMockState();
    (global as any).__billItemMock = state;

    const lastRow: BillRow = {
      kind: 'item',
      key: 'item:local_a',
      item: baseItem,
      isFirstItem: false,
      isLastItem: true,
      isGroupLastRow: true,
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<BillRowItem row={lastRow} />);
    });

    expect(state.renderCount).toBe(1);
    expect(state.lastProps.isLast).toBe(true);

    await act(async () => { renderer.unmount(); });
  });

  it('首行与组尾行外层收口容器带对应圆角样式', async () => {
    const cardRow: BillRow = {
      kind: 'item',
      key: 'item:local_a',
      item: baseItem,
      isFirstItem: true,
      isLastItem: true,
      isGroupLastRow: true,
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<BillRowItem row={cardRow} />);
    });
    await flush();

    const cardNodes = renderer.root.findAll(
      (n: any) =>
        n.props?.style &&
        StyleSheet.flatten(n.props.style)?.borderTopLeftRadius === 12 &&
        StyleSheet.flatten(n.props.style)?.marginHorizontal !== undefined
    );
    expect(cardNodes.length).toBeGreaterThan(0);
    const flatStyle = StyleSheet.flatten(cardNodes[0].props.style);
    expect(flatStyle).toMatchObject({
      borderTopLeftRadius: 12,
      borderTopRightRadius: 12,
      borderBottomLeftRadius: 12,
      borderBottomRightRadius: 12,
    });
    // #40：扁平化行不应有 elevation 阴影（此前 elevation: 2 导致分组首/尾 item 露出阴影）
    expect(flatStyle.elevation).toBeUndefined();

    await act(async () => { renderer.unmount(); });
  });

  it('header 行不渲染 BillItem', async () => {
    const state = createMockState();
    (global as any).__billItemMock = state;

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<BillRowItem row={headerRow} />);
    });
    await flush();

    expect(state.renderCount).toBe(0);

    await act(async () => { renderer.unmount(); });
  });

  function findCardNode(renderer: TestRenderer.ReactTestRenderer) {
    const nodes = renderer.root.findAll((n: any) => {
      const flat = n.props?.style ? StyleSheet.flatten(n.props.style) : null;
      return !!flat && flat.marginHorizontal !== undefined;
    });
    expect(nodes.length).toBeGreaterThan(0);
    return nodes[0];
  }

  it('首 item 行带 gap 偏移且不裁剪', async () => {
    const firstRow: BillRow = {
      kind: 'item',
      key: 'item:local_a',
      item: baseItem,
      isFirstItem: true,
      isLastItem: false,
      isGroupLastRow: false,
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<BillRowItem row={firstRow} />);
    });
    await flush();

    const style = StyleSheet.flatten(findCardNode(renderer).props.style);
    expect(style.marginTop).toBe(-12);
    expect(style.borderTopLeftRadius).toBe(12);
    expect(style.overflow).not.toBe('hidden');

    await act(async () => { renderer.unmount(); });
  });

  it('中间行保留 overflow 裁剪、无圆角无 gap', async () => {
    const middleRow: BillRow = {
      kind: 'item',
      key: 'item:local_a',
      item: baseItem,
      isFirstItem: false,
      isGroupLastRow: false,
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<BillRowItem row={middleRow} />);
    });
    await flush();

    const style = StyleSheet.flatten(findCardNode(renderer).props.style);
    expect(style.overflow).toBe('hidden');
    expect(style.borderTopLeftRadius).toBeUndefined();
    expect(style.borderTopRightRadius).toBeUndefined();
    expect(style.borderBottomLeftRadius).toBeUndefined();
    expect(style.borderBottomRightRadius).toBeUndefined();
    expect(style.marginTop).not.toBe(-12);

    await act(async () => { renderer.unmount(); });
  });

  it('组尾行带底部圆角且裁剪', async () => {
    const groupLastRow: BillRow = {
      kind: 'item',
      key: 'item:local_a',
      item: baseItem,
      isFirstItem: false,
      isLastItem: true,
      isGroupLastRow: true,
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<BillRowItem row={groupLastRow} />);
    });
    await flush();

    const style = StyleSheet.flatten(findCardNode(renderer).props.style);
    expect(style.borderBottomLeftRadius).toBe(12);
    expect(style.borderBottomRightRadius).toBe(12);
    expect(style.overflow).toBe('hidden');

    await act(async () => { renderer.unmount(); });
  });

  it('单条分组（isFirstItem && isGroupLastRow）四角有圆角且裁剪', async () => {
    const singleGroupRow: BillRow = {
      kind: 'item',
      key: 'item:local_a',
      item: baseItem,
      isFirstItem: true,
      isLastItem: true,
      isGroupLastRow: true,
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<BillRowItem row={singleGroupRow} />);
    });
    await flush();

    const style = StyleSheet.flatten(findCardNode(renderer).props.style);
    expect(style.borderTopLeftRadius).toBe(12);
    expect(style.borderTopRightRadius).toBe(12);
    expect(style.borderBottomLeftRadius).toBe(12);
    expect(style.borderBottomRightRadius).toBe(12);
    expect(style.overflow).toBe('hidden');
    expect(style.marginTop).toBe(-12);

    await act(async () => { renderer.unmount(); });
  });
});
