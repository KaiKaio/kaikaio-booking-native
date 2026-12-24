import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import AnimatedNumber from '../components/AnimatedNumber';

jest.mock('react-native-reanimated', () => require('react-native-reanimated/mock'));

const style = { fontSize: 20, fontWeight: 'bold' as const };

/**
 * 从渲染树中提取显示文本：
 * mock 环境下 Animated.Text 透传为 RN Text，文本值通过 text prop（DerivedValue）
 * 传入，因此优先读取 props.text；同时兼容普通 children 文本。
 */
function extractText(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join('');
  }
  const propText = node.props?.text;
  if (typeof propText === 'string') {
    return propText;
  }
  if (propText && typeof propText === 'object' && typeof propText.value === 'string') {
    return propText.value;
  }
  return extractText(node.children);
}

describe('AnimatedNumber', () => {
  it('初始渲染：value=1234.5、precision 默认 2 → 渲染文本为 1234.50', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<AnimatedNumber value={1234.5} style={style} />);
    });

    expect(extractText(renderer.toJSON())).toBe('1234.50');

    await act(async () => { renderer.unmount(); });
  });

  it('value 变化：重渲染不抛错且渲染文本更新', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<AnimatedNumber value={100} style={style} />);
    });
    expect(extractText(renderer.toJSON())).toBe('100.00');

    await act(async () => {
      renderer.update(<AnimatedNumber value={250.5} style={style} />);
    });
    expect(extractText(renderer.toJSON())).toBe('250.50');

    await act(async () => { renderer.unmount(); });
  });

  it('duration=0：直接赋值路径不抛错且渲染正常', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <AnimatedNumber value={7} duration={0} style={style} />
      );
    });

    expect(extractText(renderer.toJSON())).toBe('7.00');

    await act(async () => { renderer.unmount(); });
  });

  it('precision 变化：不抛错，初始文本按新精度更新', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <AnimatedNumber value={12.5} precision={1} style={style} />
      );
    });
    expect(extractText(renderer.toJSON())).toBe('12.5');

    await act(async () => {
      renderer.update(<AnimatedNumber value={12.5} precision={2} style={style} />);
    });
    expect(extractText(renderer.toJSON())).toBe('12.50');

    await act(async () => { renderer.unmount(); });
  });
});
