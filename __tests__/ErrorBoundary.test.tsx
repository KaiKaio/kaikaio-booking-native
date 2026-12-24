import React from 'react';
import { Text, TouchableOpacity } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import ErrorBoundary from '../components/ErrorBoundary';

jest.mock('@sentry/react-native', () => ({
  captureException: jest.fn(),
}));

jest.mock('../utils/crashLogger', () => ({
  recordCrash: jest.fn(() => Promise.resolve()),
}));

function Bomb(): React.ReactElement {
  throw new Error('boom');
}

function findButton(renderer: TestRenderer.ReactTestRenderer, label: string) {
  return renderer.root
    .findAllByType(TouchableOpacity)
    .find((node) => node.findAllByType(Text).some((text) => text.props.children === label));
}

describe('ErrorBoundary', () => {
  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('子组件抛错时展示降级界面', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <ErrorBoundary>
          <Bomb />
        </ErrorBoundary>,
      );
    });

    expect(JSON.stringify(renderer.toJSON())).toContain('页面出了点问题');

    await act(async () => {
      renderer.unmount();
    });
  });

  it('resetKey 变化时清空错误并恢复渲染', async () => {
    let shouldThrow = true;
    const Toggle = () => {
      if (shouldThrow) {
        throw new Error('boom');
      }
      return <Text>已恢复</Text>;
    };

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <ErrorBoundary resetKey="List">
          <Toggle />
        </ErrorBoundary>,
      );
    });
    expect(JSON.stringify(renderer.toJSON())).toContain('页面出了点问题');

    shouldThrow = false;
    await act(async () => {
      renderer.update(
        <ErrorBoundary resetKey="Account">
          <Toggle />
        </ErrorBoundary>,
      );
    });
    expect(JSON.stringify(renderer.toJSON())).not.toContain('页面出了点问题');
    expect(JSON.stringify(renderer.toJSON())).toContain('已恢复');

    await act(async () => {
      renderer.unmount();
    });
  });

  it('传 onResetToHome 时渲染「回首页」按钮并触发回调', async () => {
    const onResetToHome = jest.fn();
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <ErrorBoundary onResetToHome={onResetToHome}>
          <Bomb />
        </ErrorBoundary>,
      );
    });

    const button = findButton(renderer, '回首页');
    expect(button).toBeDefined();
    await act(async () => {
      button!.props.onPress();
    });
    expect(onResetToHome).toHaveBeenCalledTimes(1);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('传 onRelogin 时渲染「重新登录」按钮并触发回调', async () => {
    const onRelogin = jest.fn();
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <ErrorBoundary onRelogin={onRelogin}>
          <Bomb />
        </ErrorBoundary>,
      );
    });

    const button = findButton(renderer, '重新登录');
    expect(button).toBeDefined();
    await act(async () => {
      button!.props.onPress();
    });
    expect(onRelogin).toHaveBeenCalledTimes(1);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('不传回调时不渲染「回首页」「重新登录」按钮', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <ErrorBoundary>
          <Bomb />
        </ErrorBoundary>,
      );
    });

    expect(findButton(renderer, '回首页')).toBeUndefined();
    expect(findButton(renderer, '重新登录')).toBeUndefined();
    expect(renderer.root.findAllByType(TouchableOpacity)).toHaveLength(1);

    await act(async () => {
      renderer.unmount();
    });
  });
});
