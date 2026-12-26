import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

// Modal mock：透传 children，visible=false 时不渲染（同 BillFormEmptyCategory.test.tsx）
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

jest.mock('../services/user', () => ({
  getSessions: jest.fn(),
  revokeSession: jest.fn(),
  logoutAll: jest.fn(),
}));

jest.mock('../utils/authStorage', () => ({
  getAuthToken: jest.fn(),
}));

jest.mock('../hooks/useLocalLogout', () => ({
  useLocalLogout: () => (global as any).__mockLocalLogout,
}));

import Sessions from '../pages/Sessions';
import { getSessions, revokeSession, logoutAll, UserSession } from '../services/user';
import { getAuthToken } from '../utils/authStorage';

const mockGetSessions = getSessions as jest.Mock;
const mockRevokeSession = revokeSession as jest.Mock;
const mockLogoutAll = logoutAll as jest.Mock;
const mockGetAuthToken = getAuthToken as jest.Mock;

const EXP_MS = Date.UTC(2026, 11, 26, 12, 0, 0);
const CURRENT_TOKEN = (() => {
  const encode = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
    userid: '7',
    exp: EXP_MS / 1000,
  })}.sig`;
})();

const CURRENT_SESSION: UserSession = {
  id: 11,
  jti: null,
  device: 'Pixel 9',
  ip: '10.0.0.2',
  created_at: '2026-12-26 12:00:00',
  expires_at: '2026-12-26 20:00:00',
  revoked: 0,
};

const OTHER_SESSION: UserSession = {
  id: 12,
  jti: null,
  device: 'iPhone 15',
  ip: '10.0.0.3',
  created_at: '2026-12-26 09:00:00',
  expires_at: '2026-12-26 18:30:00',
  revoked: 0,
};

let activeSessions: UserSession[] = [];

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise(resolve => setImmediate(resolve));
  });
}

async function renderSessions() {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<Sessions />);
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

describe('Sessions 设备列表与退出其他设备（issue #27）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    activeSessions = [CURRENT_SESSION, OTHER_SESSION];
    mockGetSessions.mockImplementation(async () => ({
      code: 200,
      data: { sessions: activeSessions },
    }));
    mockGetAuthToken.mockResolvedValue(CURRENT_TOKEN);
    mockRevokeSession.mockImplementation(async (id: number) => {
      activeSessions = activeSessions.filter(session => session.id !== id);
      return { code: 200 };
    });
    mockLogoutAll.mockResolvedValue({ code: 200, msg: '已全部下线', data: { revoked: 2 } });
    (global as any).__mockLocalLogout = jest.fn(async () => {});
    (global as any).__lastAlert = undefined;
  });

  it('展示会话 device/ip/时间并标注当前设备', async () => {
    const renderer = await renderSessions();

    expect(hasText(renderer, 'Pixel 9')).toBe(true);
    expect(hasText(renderer, 'iPhone 15')).toBe(true);
    expect(hasText(renderer, 'IP：10.0.0.3')).toBe(true);
    expect(hasText(renderer, '登录时间：2026-12-26 09:00')).toBe(true);
    expect(hasText(renderer, '到期时间：2026-12-26 18:30')).toBe(true);
    expect(hasText(renderer, '当前设备')).toBe(true);
    expect(hasText(renderer, '退出其他设备')).toBe(true);
    expect(hasText(renderer, '退出全部设备')).toBe(true);

    await act(async () => { renderer.unmount(); });
  });

  it('单行「下线」带二次确认，确认后仅撤销该会话', async () => {
    const renderer = await renderSessions();

    // 第 2 行是其他设备 iPhone 15
    act(() => { collectPressablesByText(renderer, '下线')[1].props.onPress(); });
    await flush();
    // 未确认前不调用接口
    expect(mockRevokeSession).not.toHaveBeenCalled();
    expect(hasText(renderer, '确定下线「iPhone 15」吗')).toBe(true);

    act(() => { pressByText(renderer, '下线', 'last'); });
    await flush();

    expect(mockRevokeSession).toHaveBeenCalledTimes(1);
    expect(mockRevokeSession).toHaveBeenCalledWith(12);
    expect((global as any).__mockLocalLogout).not.toHaveBeenCalled();

    await act(async () => { renderer.unmount(); });
  });

  it('下线当前设备后清理本地并回到登录页', async () => {
    const renderer = await renderSessions();

    act(() => { collectPressablesByText(renderer, '下线')[0].props.onPress(); });
    await flush();
    expect(hasText(renderer, '下线当前设备后将返回登录页')).toBe(true);

    act(() => { pressByText(renderer, '下线', 'last'); });
    await flush();

    expect(mockRevokeSession).toHaveBeenCalledWith(11);
    expect((global as any).__mockLocalLogout).toHaveBeenCalledTimes(1);

    await act(async () => { renderer.unmount(); });
  });

  it('「退出其他设备」只撤销其他会话，保留当前设备登录', async () => {
    const renderer = await renderSessions();

    act(() => { pressByText(renderer, '退出其他设备'); });
    await flush();
    expect(mockRevokeSession).not.toHaveBeenCalled();
    expect(hasText(renderer, '确定退出其余 1 台设备吗')).toBe(true);

    act(() => { pressByText(renderer, '确定退出'); });
    await flush();

    expect(mockRevokeSession).toHaveBeenCalledTimes(1);
    expect(mockRevokeSession).toHaveBeenCalledWith(12);
    expect((global as any).__mockLocalLogout).not.toHaveBeenCalled();
    expect((global as any).__lastAlert).toEqual(['提示', '已退出其他设备']);

    await act(async () => { renderer.unmount(); });
  });

  it('「退出全部设备」确认后调用 logoutAll 并本地回登录页', async () => {
    const renderer = await renderSessions();

    act(() => { pressByText(renderer, '退出全部设备'); });
    await flush();
    expect(mockLogoutAll).not.toHaveBeenCalled();

    act(() => { pressByText(renderer, '确定退出'); });
    await flush();

    expect(mockLogoutAll).toHaveBeenCalledTimes(1);
    expect((global as any).__mockLocalLogout).toHaveBeenCalledTimes(1);

    await act(async () => { renderer.unmount(); });
  });

  it('加载失败展示错误并可重试', async () => {
    mockGetSessions.mockRejectedValueOnce(new Error('NETWORK_UNAVAILABLE'));
    const renderer = await renderSessions();

    expect(hasText(renderer, 'NETWORK_UNAVAILABLE')).toBe(true);

    act(() => { pressByText(renderer, '重试'); });
    await flush();

    expect(hasText(renderer, 'Pixel 9')).toBe(true);

    await act(async () => { renderer.unmount(); });
  });
});
