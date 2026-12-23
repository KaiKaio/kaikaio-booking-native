import React from 'react';
import { StyleSheet } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

// RN jest preset 的 Modal mock（mockComponent 产物）在 toJSON() 里会被过滤成 null，
// 导致 Modal 内整个表单无法断言。这里直接覆盖 Libraries/Modal/Modal 的解析路径：
// visible=false 渲染 null，否则用 View 透传 children，模拟原生 Modal 的显隐行为。
// 注意：jest.mock 工厂会被提升到 import 之前，工厂内必须用 requireActual 取依赖，
// 且用 createElement 而非 JSX，否则引用顶层 import 会命中暂时性死区。
jest.mock('react-native/Libraries/Modal/Modal', () => {
  const React = jest.requireActual('react');
  // 用字符串标签 'View'：RN 0.81 preset 的 mockComponent 产物在 toJSON() 里
  // 会被过滤成 null，且工厂内 requireActual 深路径/根入口都会绕过 haste
  // mock 注册踩雷；字符串标签由 test renderer 直接处理，渲染树可见。
  const Modal = (props: any) =>
    props.visible === false
      ? null
      : React.createElement('View', null, props.children);
  return { __esModule: true, default: Modal };
});

import BillForm, { defaultCategoryFor } from '../components/BillForm';

// 在启用 fake timers 前保存真实的 setImmediate，避免冲刷段被假定时器挂起
const realSetImmediate = setImmediate;

const EXP: any = { id: 1, name: '餐饮', type: '1', icon: '🍚' };
const EXP2: any = { id: 2, name: '交通', type: '1', icon: '🚌' };
const INC: any = { id: 3, name: '工资', type: '2', icon: '💵' };

jest.mock('../context/CategoryContext', () => ({
  useCategory: () => ({ categories: (global as any).__mockCategories || [] }),
}));

jest.mock('../utils/categoryUsage', () => {
  const actual = jest.requireActual('../utils/categoryUsage');
  return {
    ...actual,
    getCategoryUsageMap: jest.fn(() => Promise.resolve({ 2: 500, 1: 100 })),
    recordCategoryUsage: jest.fn(() => Promise.resolve()),
  };
});

jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (key: string) =>
        store.has(key) ? store.get(key)! : null
      ),
      setItem: jest.fn(async (key: string, value: string) => {
        store.set(key, value);
      }),
      removeItem: jest.fn(async (key: string) => {
        store.delete(key);
      }),
      getAllKeys: jest.fn(async () => Array.from(store.keys())),
      multiRemove: jest.fn(async (keys: string[]) => {
        keys.forEach(key => store.delete(key));
      }),
      clear: jest.fn(async () => {
        store.clear();
      }),
    },
  };
});

jest.mock('../utils/navigationRef', () => ({
  navigate: jest.fn(),
}));

jest.mock('react-native-reanimated-carousel', () => () => null);

let formRef: any;

async function renderForm() {
  let renderer!: TestRenderer.ReactTestRenderer;
  // React 19 test renderer 必须用 await act(async () => create(...)) 提交，
  // 同步 act 会在提交前返回，toJSON() 为 null。
  await act(async () => {
    renderer = TestRenderer.create(<BillForm ref={r => { formRef = r; }} />);
  });
  await flush();
  return renderer;
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => realSetImmediate(resolve));
    jest.runAllTimers();
  });
}

async function openForm(
  renderer: TestRenderer.ReactTestRenderer,
  data?: any,
  options?: any
) {
  act(() => {
    formRef.open(data, options);
  });
  await flush();
  return renderer;
}

async function reRender(renderer: TestRenderer.ReactTestRenderer) {
  await act(async () => {
    renderer.update(<BillForm ref={r => { formRef = r; }} />);
  });
}

function readAmount(renderer: TestRenderer.ReactTestRenderer): string {
  const currencyNodes = renderer.root.findAll(
    (n: any) => n.props && n.props.children === '￥'
  );
  for (const currency of currencyNodes) {
    let ancestor: any = currency.parent;
    for (let i = 0; i < 5 && ancestor; i++) {
      const textNodes = ancestor.findAll(
        (n: any) =>
          n.props &&
          typeof n.props.children === 'string' &&
          n.props.children !== '￥' &&
          /^[0-9.]+$/.test(n.props.children)
      );
      if (textNodes.length > 0) {
        return textNodes[0].props.children;
      }
      ancestor = ancestor.parent;
    }
  }
  throw new Error('Amount text not found');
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

function readDate(renderer: TestRenderer.ReactTestRenderer): string {
  const nodes = renderer.root.findAll((n: any) => {
    if (!n.props || n.props.children == null) return false;
    return /^\d{4}-\d{2}-\d{2}$/.test(childrenText(n.props.children));
  });
  if (nodes.length === 0) {
    throw new Error('Date text not found');
  }
  return childrenText(nodes[0].props.children);
}

function getRemarkInput(renderer: TestRenderer.ReactTestRenderer): any {
  const nodes = renderer.root.findAll(
    (n: any) => n.props && n.props.placeholder === '写点什么...'
  );
  if (nodes.length === 0) {
    throw new Error('Remark input not found');
  }
  return nodes[0];
}

function readRemark(renderer: TestRenderer.ReactTestRenderer): string {
  return getRemarkInput(renderer).props.value;
}

// Keypad 的每个按键都是 TouchableOpacity 包裹一个 Text；
// Tab 同样是 TouchableOpacity 包裹 Text。按文本找到节点后向上找带 onPress 的节点触发。
function pressByText(renderer: TestRenderer.ReactTestRenderer, label: string) {
  const textNodes = renderer.root.findAll(
    (n: any) => n.props && n.props.children === label
  );
  for (const textNode of textNodes) {
    let node: any = textNode;
    while (node) {
      if (typeof node.props?.onPress === 'function') {
        node.props.onPress();
        return;
      }
      node = node.parent;
    }
  }
  throw new Error(`No pressable found for text: ${label}`);
}

function readTextFontWeight(
  renderer: TestRenderer.ReactTestRenderer,
  label: string
): string | undefined {
  const nodes = renderer.root.findAll(
    (n: any) => n.props && n.props.children === label && n.props.style
  );
  if (nodes.length === 0) {
    throw new Error(`Text not found: ${label}`);
  }
  const style = StyleSheet.flatten(nodes[0].props.style) as any;
  return style?.fontWeight;
}

describe('BillFormReset', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    (global as any).__mockCategories = [EXP, EXP2, INC];
    formRef = undefined;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('defaultCategoryFor：类型内按 LRU 选择，类型无分类时回退', () => {
    expect(defaultCategoryFor('1', [EXP2, EXP], { 1: 100, 2: 500 })?.id).toBe(2);
    expect(defaultCategoryFor('2', [EXP], {})).toBe(EXP);
    expect(defaultCategoryFor('1', [], {})).toBeUndefined();
  });

  it('切换收支类型不重置金额、备注和日期', async () => {
    const renderer = await renderForm();
    await openForm(renderer);

    act(() => { pressByText(renderer, '8'); });
    act(() => { pressByText(renderer, '8'); });
    act(() => { getRemarkInput(renderer).props.onChangeText('午饭'); });
    await flush();

    expect(readAmount(renderer)).toBe('88');
    expect(readRemark(renderer)).toBe('午饭');
    const dateBefore = readDate(renderer);

    act(() => { pressByText(renderer, '收入'); });
    await flush();

    expect(readAmount(renderer)).toBe('88');
    expect(readRemark(renderer)).toBe('午饭');
    expect(readDate(renderer)).toBe(dateBefore);

    // 再点回支出，金额/备注仍不丢失
    act(() => { pressByText(renderer, '支出'); });
    await flush();

    expect(readAmount(renderer)).toBe('88');
    expect(readRemark(renderer)).toBe('午饭');
    expect(readDate(renderer)).toBe(dateBefore);

    await act(async () => { renderer.unmount(); });
  });

  it('分类数组刷新（换新引用）不重置已输入金额和备注', async () => {
    const renderer = await renderForm();
    await openForm(renderer);

    act(() => { pressByText(renderer, '6'); });
    act(() => { pressByText(renderer, '6'); });
    await flush();

    expect(readAmount(renderer)).toBe('66');
    expect(readRemark(renderer)).toBe('');

    await act(async () => {
      (global as any).__mockCategories = [EXP, EXP2, INC].map(c => ({ ...c }));
      reRender(renderer);
    });
    await flush();

    expect(readAmount(renderer)).toBe('66');
    expect(readRemark(renderer)).toBe('');

    await act(async () => { renderer.unmount(); });
  });

  it('分类晚到后只补位默认分类，不重置金额', async () => {
    (global as any).__mockCategories = [];
    const renderer = await renderForm();
    await openForm(renderer);

    expect(readAmount(renderer)).toBe('0');

    await act(async () => {
      (global as any).__mockCategories = [EXP, INC];
      reRender(renderer);
    });
    await flush();

    expect(readAmount(renderer)).toBe('0');

    await act(async () => { renderer.unmount(); });
  });

  it('编辑模式点支出 tab 不重置金额、备注与日期', async () => {
    (global as any).__mockCategories = [EXP, INC];
    const renderer = await renderForm();
    await openForm(renderer, {
      amount: 55.5,
      category: 3,
      categoryName: '工资',
      date: '2026-12-20',
      remark: '年终奖',
      type: '2',
    });

    expect(readAmount(renderer)).toBe('55.5');
    expect(readRemark(renderer)).toBe('年终奖');
    expect(readDate(renderer)).toBe('2026-12-20');
    expect(readTextFontWeight(renderer, '收入')).toBe('600');

    act(() => { pressByText(renderer, '支出'); });
    await flush();

    expect(readAmount(renderer)).toBe('55.5');
    expect(readRemark(renderer)).toBe('年终奖');
    expect(readDate(renderer)).toBe('2026-12-20');

    await act(async () => { renderer.unmount(); });
  });
});
