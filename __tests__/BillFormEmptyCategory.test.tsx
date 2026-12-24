import React from 'react';
import { StyleSheet } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

// 与 BillFormReset.test.tsx 相同的 Modal 覆盖：preset 的 Modal mock 会被 toJSON 过滤，
// 这里用字符串标签 'View' 透传 children，visible=false 时渲染 null。
jest.mock('react-native/Libraries/Modal/Modal', () => {
  const React = jest.requireActual('react');
  const Modal = (props: any) =>
    props.visible === false
      ? null
      : React.createElement('View', null, props.children);
  return { __esModule: true, default: Modal };
});

// preset 没有 mock Alert，真实现依赖 native 模块；这里记录最后一次 alert 参数。
jest.mock('react-native/Libraries/Alert/Alert', () => ({
  __esModule: true,
  default: {
    alert: (...args: any[]) => {
      (global as any).__lastAlert = args;
    },
  },
}));

import BillForm from '../components/BillForm';
import { navigate } from '../utils/navigationRef';

// 在启用 fake timers 前保存真实的 setImmediate，避免冲刷段被假定时器挂起
const realSetImmediate = setImmediate;

const EXP: any = { id: 1, name: '餐饮', type: '1', icon: '🍚' };
const EXP2: any = { id: 2, name: '交通', type: '1', icon: '🚌' };
const INC: any = { id: 3, name: '工资', type: '2', icon: '💵' };

jest.mock('../context/CategoryContext', () => ({
  useCategory: () => ({
    categories: (global as any).__mockCategories || [],
    refreshCategories: (global as any).__mockRefreshCategories,
  }),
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

// 需要渲染分类项以便测试「手动点选分类」：按 data 调用 renderItem 渲染页面
jest.mock('react-native-reanimated-carousel', () => {
  const actualReact = jest.requireActual('react');
  const Carousel = (props: any) =>
    actualReact.createElement(
      'View',
      null,
      (props.data || []).map((item: any, index: number) =>
        actualReact.createElement(
          'View',
          { key: index },
          props.renderItem ? props.renderItem({ item, index }) : null
        )
      )
    );
  return { __esModule: true, default: Carousel };
});

let formRef: any;

async function renderForm(onSubmit?: (data: any) => void) {
  let renderer!: TestRenderer.ReactTestRenderer;
  // React 19 test renderer 必须用 await act(async () => create(...)) 提交，
  // 同步 act 会在提交前返回，toJSON() 为 null。
  await act(async () => {
    renderer = TestRenderer.create(
      <BillForm ref={r => { formRef = r; }} onSubmit={onSubmit} />
    );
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

function childrenText(children: any): string {
  if (typeof children === 'string' || typeof children === 'number') {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map(childrenText).join('');
  }
  return '';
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

// 按文本找到节点后向上找带 onPress 的节点触发（同 BillFormReset.test.tsx）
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

function hasText(renderer: TestRenderer.ReactTestRenderer, label: string): boolean {
  return (
    renderer.root.findAll(
      (n: any) => n.props && n.props.children === label
    ).length > 0
  );
}

// 找「完成」按钮：从文本节点向上找同时带 onPress 与 disabled 的 TouchableOpacity 节点
function findSubmitButton(renderer: TestRenderer.ReactTestRenderer): any {
  const textNodes = renderer.root.findAll(
    (n: any) => n.props && n.props.children === '完成'
  );
  for (const textNode of textNodes) {
    let node: any = textNode;
    while (node) {
      if (
        node.props &&
        typeof node.props.onPress === 'function' &&
        'disabled' in node.props
      ) {
        return node;
      }
      node = node.parent;
    }
  }
  throw new Error('Submit button not found');
}

// 直接调用提交按钮 onPress（真实禁用由 disabled prop 保证，这里验证守卫兜底）
function triggerSubmit(renderer: TestRenderer.ReactTestRenderer) {
  findSubmitButton(renderer).props.onPress();
}

describe('BillFormEmptyCategory', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    (global as any).__mockCategories = [EXP, EXP2, INC];
    (global as any).__mockRefreshCategories = jest.fn(async () => {});
    (global as any).__lastAlert = undefined;
    (navigate as jest.Mock).mockClear();
    formRef = undefined;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('分类为空时显示空态引导且提交按钮禁用', async () => {
    (global as any).__mockCategories = [];
    const renderer = await renderForm();
    await openForm(renderer);

    expect(hasText(renderer, '暂无分类')).toBe(true);
    expect(hasText(renderer, '重试')).toBe(true);
    expect(hasText(renderer, '新建分类')).toBe(true);

    const submit = findSubmitButton(renderer);
    expect(submit.props.disabled).toBe(true);
    const style = StyleSheet.flatten(submit.props.style);
    expect(style).toMatchObject({ opacity: 0.4 });

    await act(async () => { renderer.unmount(); });
  });

  it('分类为空时提交弹出提示且不调用 onSubmit', async () => {
    (global as any).__mockCategories = [];
    const onSubmit = jest.fn();
    const renderer = await renderForm(onSubmit);
    await openForm(renderer);

    act(() => { pressByText(renderer, '8'); });
    act(() => { pressByText(renderer, '8'); });
    await flush();
    expect(readAmount(renderer)).toBe('88');

    expect(() => {
      act(() => { triggerSubmit(renderer); });
    }).not.toThrow();
    await flush();

    expect((global as any).__lastAlert).toEqual(['提示', '暂无可用分类，请先新建分类']);
    expect(onSubmit).not.toHaveBeenCalled();

    await act(async () => { renderer.unmount(); });
  });

  it('分类为空时点击新建分类跳转分类编辑页', async () => {
    (global as any).__mockCategories = [];
    const renderer = await renderForm();
    await openForm(renderer);

    act(() => { pressByText(renderer, '新建分类'); });
    await flush();

    expect(navigate).toHaveBeenCalledWith('CategoryEdit', { type: '1' });

    await act(async () => { renderer.unmount(); });
  });

  it('分类为空时点击重试调用 refreshCategories', async () => {
    (global as any).__mockCategories = [];
    const renderer = await renderForm();
    await openForm(renderer);
    const refreshMock = (global as any).__mockRefreshCategories as jest.Mock;
    refreshMock.mockClear();

    act(() => { pressByText(renderer, '重试'); });
    await flush();

    expect(refreshMock).toHaveBeenCalledTimes(1);

    await act(async () => { renderer.unmount(); });
  });

  it('分类晚到时自动补位默认分类并可提交已输入金额', async () => {
    (global as any).__mockCategories = [];
    const onSubmit = jest.fn();
    const renderer = await renderForm(onSubmit);
    await openForm(renderer);

    act(() => { pressByText(renderer, '8'); });
    act(() => { pressByText(renderer, '8'); });
    await flush();
    expect(readAmount(renderer)).toBe('88');

    // 分类为空时提交按钮仍禁用
    expect(findSubmitButton(renderer).props.disabled).toBe(true);

    await act(async () => {
      (global as any).__mockCategories = [EXP, INC];
      renderer.update(<BillForm ref={r => { formRef = r; }} onSubmit={onSubmit} />);
    });
    await flush();

    expect(findSubmitButton(renderer).props.disabled).toBe(false);

    act(() => { triggerSubmit(renderer); });
    await flush();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      amount: 88,
      category: EXP.id,
      categoryName: EXP.name,
      type: '1',
    }));

    await act(async () => { renderer.unmount(); });
  });

  it('用户手动点选分类后，分类数组刷新不覆盖用户选择', async () => {
    (global as any).__mockCategories = [EXP, EXP2, INC];
    const onSubmit = jest.fn();
    const renderer = await renderForm(onSubmit);
    await openForm(renderer);

    act(() => { pressByText(renderer, '8'); });
    act(() => { pressByText(renderer, '8'); });
    await flush();

    // 默认 LRU 为 EXP2（交通）；手动点选餐饮（EXP）
    act(() => { pressByText(renderer, '餐饮'); });
    await flush();

    // 分类数组换新引用触发重渲染
    await act(async () => {
      (global as any).__mockCategories = [EXP, EXP2, INC].map(c => ({ ...c }));
      renderer.update(<BillForm ref={r => { formRef = r; }} onSubmit={onSubmit} />);
    });
    await flush();

    act(() => { triggerSubmit(renderer); });
    await flush();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      amount: 88,
      category: EXP.id,
      categoryName: EXP.name,
    }));

    await act(async () => { renderer.unmount(); });
  });

  it('手动选分类后切换收支类型仍不重置金额、备注和日期', async () => {
    (global as any).__mockCategories = [EXP, EXP2, INC];
    const renderer = await renderForm();
    await openForm(renderer);

    act(() => { pressByText(renderer, '8'); });
    act(() => { pressByText(renderer, '8'); });
    act(() => { getRemarkInput(renderer).props.onChangeText('午饭'); });
    await flush();

    act(() => { pressByText(renderer, '餐饮'); });
    await flush();

    const dateBefore = readDate(renderer);

    act(() => { pressByText(renderer, '收入'); });
    await flush();

    expect(readAmount(renderer)).toBe('88');
    expect(readRemark(renderer)).toBe('午饭');
    expect(readDate(renderer)).toBe(dateBefore);

    act(() => { pressByText(renderer, '支出'); });
    await flush();

    expect(readAmount(renderer)).toBe('88');
    expect(readRemark(renderer)).toBe('午饭');
    expect(readDate(renderer)).toBe(dateBefore);

    await act(async () => { renderer.unmount(); });
  });
});
