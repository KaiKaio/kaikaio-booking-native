import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import AnimatedNumber from '../components/AnimatedNumber';

const style = { fontSize: 20, fontWeight: 'bold' as const };

/**
 * 从渲染树中提取显示文本。
 * 降级为普通 Text + JS rAF 滚动后（issue #41），文本位于 Text 节点的
 * children；渲染文本是当前显示值的纯函数，重渲染不改变其正确性。
 */
function extractText(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join('');
  }
  return extractText(node.children);
}

/** 等待真定时器 rAF 动画收敛（duration 500ms，留 200ms 余量） */
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('AnimatedNumber', () => {
  it('初始渲染：value=1234.5、precision 默认 2 → 渲染文本为 1234.50', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<AnimatedNumber value={1234.5} style={style} />);
    });

    expect(extractText(renderer.toJSON())).toBe('1234.50');

    await act(async () => { renderer.unmount(); });
  });

  it('value 变化：从旧值滚动过渡，动画结束后收敛到新值', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<AnimatedNumber value={100} style={style} />);
    });
    expect(extractText(renderer.toJSON())).toBe('100.00');

    await act(async () => {
      renderer.update(<AnimatedNumber value={250.5} style={style} />);
    });
    await act(async () => { await sleep(700); });
    expect(extractText(renderer.toJSON())).toBe('250.50');

    await act(async () => { renderer.unmount(); });
  });

  it('回归（#41）：动画收敛后的无关重渲染，数值保持显示不消失', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<AnimatedNumber value={100} style={style} />);
    });
    await act(async () => {
      renderer.update(<AnimatedNumber value={250.5} style={style} />);
    });
    await act(async () => { await sleep(700); });
    expect(extractText(renderer.toJSON())).toBe('250.50');

    // 模拟滚动/刷新等无关重渲染（同 value、新 style 引用）
    await act(async () => {
      renderer.update(
        <AnimatedNumber value={250.5} style={{ ...style }} />
      );
    });
    expect(extractText(renderer.toJSON())).toBe('250.50');

    await act(async () => { renderer.unmount(); });
  });

  it('动画进行中的重渲染：数值持续可见（无空白帧）', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<AnimatedNumber value={100} style={style} />);
    });
    await act(async () => {
      renderer.update(<AnimatedNumber value={250.5} style={style} />);
    });
    // 动画中途发生重渲染
    await act(async () => { await sleep(50); });
    const mid = extractText(renderer.toJSON());
    expect(mid).toMatch(/^\d+\.\d{2}$/);
    await act(async () => { await sleep(700); });
    expect(extractText(renderer.toJSON())).toBe('250.50');

    await act(async () => { renderer.unmount(); });
  });

  it('duration=0：直接跳变路径不抛错且渲染正常', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <AnimatedNumber value={7} duration={0} style={style} />
      );
    });
    expect(extractText(renderer.toJSON())).toBe('7.00');

    await act(async () => {
      renderer.update(
        <AnimatedNumber value={9} duration={0} style={style} />
      );
    });
    expect(extractText(renderer.toJSON())).toBe('9.00');

    await act(async () => { renderer.unmount(); });
  });

  it('precision 变化：不抛错，文本按新精度重新格式化', async () => {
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
