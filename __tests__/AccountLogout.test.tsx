import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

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
  default: { alert: jest.fn() },
}));

jest.mock('react-native-vector-icons/MaterialIcons', () => {
  const R = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return (props: any) => R.createElement(View, props);
});

jest.mock('@react-navigation/native', () => {
  const actual = jest.requireActual('@react-navigation/native');
  return {
    ...actual,
    useNavigation: () => ({
      navigate: (...args: any[]) => (global as any).__mockNavigate(...args),
      reset: (...args: any[]) => (global as any).__mockReset(...args),
      goBack: jest.fn(),
    }),
  };
});

jest.mock('../context/UserContext', () => ({
  useUser: () => ({
    userInfo: { id: 1, username: 'tester', signature: '', avatar: '' },
    loading: false,
    updateUserInfo: jest.fn(),
    refreshUserInfo: jest.fn(async () => {}),
    resetUserInfo: jest.fn(),
  }),
}));

jest.mock('../services/user', () => ({
  updatePassword: jest.fn(),
  updateAvatar: jest.fn(),
  uploadAvatar: jest.fn(),
  logout: jest.fn(),
}));

jest.mock('../hooks/useLocalLogout', () => ({
  useLocalLogout: () => (global as any).__mockLocalLogout,
}));

jest.mock('../services/bookkeepingStreak', () => ({
  isMotivationEnabled: jest.fn(async () => false),
  loadStreakWithCache: jest.fn(async () => null),
}));

jest.mock('../utils/storage', () => ({
  getActiveAccount: jest.fn(async () => null),
}));

jest.mock('../utils/encryption', () => ({
  setPublicKey: jest.fn(() => true),
  encryptWithOAEP: jest.fn(() => 'encrypted'),
}));

import Account from '../pages/Account';
import { logout } from '../services/user';

const mockLogout = logout as jest.Mock;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise(resolve => setImmediate(resolve));
  });
}

async function renderAccount() {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<Account />);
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

function pressByText(renderer: TestRenderer.ReactTestRenderer, label: string) {
  const textNodes = renderer.root.findAll(
    (n: any) => n.props && childrenText(n.props.children).includes(label)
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

describe('Account 退出登录对接会话撤销（issue #27）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (global as any).__mockLocalLogout = jest.fn(async () => {});
    (global as any).__mockNavigate = jest.fn();
    (global as any).__mockReset = jest.fn();
  });

  it('点击退出登录先调用 /api/user/logout，再清理本地并回登录页', async () => {
    mockLogout.mockResolvedValue({ code: 200 });
    const renderer = await renderAccount();

    act(() => { pressByText(renderer, '退出登录'); });
    await flush();

    expect(mockLogout).toHaveBeenCalledTimes(1);
    expect((global as any).__mockLocalLogout).toHaveBeenCalledTimes(1);

    await act(async () => { renderer.unmount(); });
  });

  it('离线/弱网登出接口失败时仍完成本地清理', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockLogout.mockRejectedValue(new Error('NETWORK_UNAVAILABLE'));
    const renderer = await renderAccount();

    act(() => { pressByText(renderer, '退出登录'); });
    await flush();

    expect(mockLogout).toHaveBeenCalledTimes(1);
    expect((global as any).__mockLocalLogout).toHaveBeenCalledTimes(1);

    warnSpy.mockRestore();
    await act(async () => { renderer.unmount(); });
  });

  it('点击「登录设备」进入设备列表页', async () => {
    const renderer = await renderAccount();

    act(() => { pressByText(renderer, '登录设备'); });
    await flush();

    expect((global as any).__mockNavigate).toHaveBeenCalledWith('Sessions');

    await act(async () => { renderer.unmount(); });
  });
});
