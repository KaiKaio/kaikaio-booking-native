import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { CategoryProvider, useCategory } from '../context/CategoryContext';

// 在启用 fake timers 前保存真实的 setImmediate，避免冲刷段被假定时器挂起
const realSetImmediate = setImmediate;

const EXP: any = { id: 1, name: '支出分类', type: '1', icon: '🍚' };
const INC: any = { id: 2, name: '收入分类', type: '2', icon: '💵' };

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

jest.mock('../utils/authStorage', () => ({
  getAuthToken: jest.fn(() => Promise.resolve('test-token')),
}));

jest.mock('@/services/category', () => ({
  listCategories: jest.fn(async () => ({
    code: 200,
    data: { list: (global as any).__mockCategoryList || [] },
  })),
}));

jest.mock('../components/LoadingScreen', () => ({
  LoadingScreen: () => null,
}));

jest.mock('../utils/navigationRef', () => ({
  navigate: jest.fn(),
}));

let latest: any;

function Probe({ onValue }: { onValue: (ctx: any) => void }) {
  const ctx = useCategory();
  onValue(ctx);
  return null;
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => realSetImmediate(resolve));
    jest.runAllTimers();
  });
}

async function renderProvider() {
  let renderer!: TestRenderer.ReactTestRenderer;
  // React 19 test renderer 必须用 await act(async () => create(...)) 提交
  await act(async () => {
    renderer = TestRenderer.create(
      <CategoryProvider>
        <Probe onValue={(ctx) => { latest = ctx; }} />
      </CategoryProvider>
    );
  });
  await flush();
  return renderer;
}

describe('CategoryContextStability', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    (global as any).__mockCategoryList = [EXP, INC];
    latest = undefined;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('初始挂载后从网络加载分类并置 isReady', async () => {
    const renderer = await renderProvider();

    expect(latest.categories).toHaveLength(2);
    expect(latest.isReady).toBe(true);

    await act(async () => { renderer.unmount(); });
  });

  it('三个 getter 的返回值语义保持不变', async () => {
    const renderer = await renderProvider();

    expect(latest.getCategoryIcon('支出分类')).toBe(EXP.icon);
    expect(latest.getCategoryIcon('不存在')).toBe('💰');
    expect(latest.getCategoryName(2)).toBe(INC.name);
    expect(latest.getCategoryName(999)).toBe('其他');
    expect(latest.getCategoryItem(1)).toBe(latest.categories[0]);
    expect(latest.getCategoryItem(1)).toEqual(EXP);
    expect(latest.getCategoryItem(999)).toBeNull();

    await act(async () => { renderer.unmount(); });
  });

  it('actions 引用在 categories 变化后保持稳定', async () => {
    const renderer = await renderProvider();
    const refreshBefore = latest.refreshCategories;
    const resetBefore = latest.resetCategories;

    (global as any).__mockCategoryList = [{ ...EXP, icon: '🍔' }, INC];
    await act(async () => { await latest.refreshCategories(); });
    await flush();

    expect(latest.categories[0].icon).toBe('🍔');
    expect(latest.refreshCategories).toBe(refreshBefore);
    expect(latest.resetCategories).toBe(resetBefore);

    await act(async () => { renderer.unmount(); });
  });

  it('categories 更新后 getter 换引用而 actions 引用不变', async () => {
    const renderer = await renderProvider();
    const iconBefore = latest.getCategoryIcon;
    const nameBefore = latest.getCategoryName;
    const itemBefore = latest.getCategoryItem;
    const refreshBefore = latest.refreshCategories;
    const resetBefore = latest.resetCategories;
    const categoriesBefore = latest.categories;

    (global as any).__mockCategoryList = [{ ...EXP, icon: '🍔' }, INC];
    await act(async () => { await latest.refreshCategories(); });
    await flush();

    expect(latest.categories).not.toBe(categoriesBefore);
    expect(latest.categories).toHaveLength(2);
    expect(latest.getCategoryIcon).not.toBe(iconBefore);
    expect(latest.getCategoryName).not.toBe(nameBefore);
    expect(latest.getCategoryItem).not.toBe(itemBefore);
    expect(latest.getCategoryIcon('支出分类')).toBe('🍔');
    expect(latest.refreshCategories).toBe(refreshBefore);
    expect(latest.resetCategories).toBe(resetBefore);

    await act(async () => { renderer.unmount(); });
  });

  it('输入未变的重渲染不产生新的 value 引用', async () => {
    const renderer = await renderProvider();
    (global as any).__mockCategoryList = [{ ...EXP, icon: '🍔' }, INC];
    await act(async () => { await latest.refreshCategories(); });
    await flush();

    const valueBefore = latest;
    await act(async () => {
      renderer.update(
        <CategoryProvider>
          <Probe onValue={(ctx) => { latest = ctx; }} />
        </CategoryProvider>
      );
    });
    await flush();

    expect(latest).toBe(valueBefore);

    await act(async () => { renderer.unmount(); });
  });

  it('resetCategories 清空分类、保持 isReady 并产生新 value', async () => {
    const renderer = await renderProvider();
    const valueBefore = latest;

    act(() => { latest.resetCategories(); });
    await flush();

    expect(latest.categories).toEqual([]);
    expect(latest.isReady).toBe(true);
    expect(latest).not.toBe(valueBefore);

    await act(async () => { renderer.unmount(); });
  });
});
