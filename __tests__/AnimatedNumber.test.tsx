import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import AnimatedNumber from '../components/AnimatedNumber';

const style = { fontSize: 20, fontWeight: 'bold' as const };
/** 两位小数的格式化数值（非空白断言用） */
const FMT2 = /^\d+\.\d{2}$/;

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

/**
 * 轮询等待渲染文本达到期望值。
 * 动画走真实 rAF（RN jest preset 的 setTimeout 0 实现）：慢机器上 500ms 动画
 * 的实际耗时更长，固定 sleep(700) 只有 200ms 余量、会 flake；改为轮询直到
 * 收敛（上限 4s），确定性优先。
 */
async function waitForText(
  renderer: TestRenderer.ReactTestRenderer,
  expected: string,
  timeoutMs = 4000
): Promise<string> {
  const start = Date.now();
  for (;;) {
    const text = extractText(renderer.toJSON());
    if (text === expected) {
      return text;
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error(`等待文本 "${expected}" 超时，最后一次: "${text}"`);
    }
    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });
  }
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

  it('value 变化：收敛到新值', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<AnimatedNumber value={100} style={style} />);
    });
    expect(extractText(renderer.toJSON())).toBe('100.00');

    await act(async () => {
      renderer.update(<AnimatedNumber value={250.5} style={style} />);
    });
    await waitForText(renderer, '250.50');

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
    await waitForText(renderer, '250.50');

    // 模拟滚动/刷新等无关重渲染：同 value、新 style 引用（绕过 React.memo 强制真重渲染）
    await act(async () => {
      renderer.update(<AnimatedNumber value={250.5} style={{ ...style }} />);
    });
    expect(extractText(renderer.toJSON())).toBe('250.50');

    await act(async () => { renderer.unmount(); });
  });

  it('回归（#41）：动画开始后强制重渲染，文本非空白且最终收敛到新值', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<AnimatedNumber value={100} style={style} />);
    });
    await act(async () => {
      renderer.update(<AnimatedNumber value={250.5} style={style} />);
    });
    // 动画已启动（rAF 已排程）时立即强制真重渲染；文本必须是格式化数值而非空白
    await act(async () => {
      renderer.update(<AnimatedNumber value={250.5} style={{ ...style }} />);
    });
    expect(extractText(renderer.toJSON())).toMatch(FMT2);
    await waitForText(renderer, '250.50');

    await act(async () => { renderer.unmount(); });
  });

  it('动画期间 value 再次变化：收敛到最新值（取消/重启路径）', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<AnimatedNumber value={100} style={style} />);
    });
    await act(async () => {
      renderer.update(<AnimatedNumber value={250.5} style={style} />);
    });
    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });
    await act(async () => {
      renderer.update(<AnimatedNumber value={999.99} style={style} />);
    });
    await waitForText(renderer, '999.99');

    await act(async () => { renderer.unmount(); });
  });

  it('动画期间卸载：取消已排程的 rAF，不泄漏', async () => {
    const cancelSpy = jest.spyOn(global, 'cancelAnimationFrame');
    let renderer!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        renderer = TestRenderer.create(<AnimatedNumber value={100} style={style} />);
      });
      await act(async () => {
        renderer.update(<AnimatedNumber value={250.5} style={style} />);
      });
      // 初始渲染 from===to 不排程动画，首次 update 后 effect cleanup 也不会取消
      expect(cancelSpy).not.toHaveBeenCalled();

      await act(async () => { renderer.unmount(); });
      expect(cancelSpy).toHaveBeenCalledTimes(1);
    } finally {
      cancelSpy.mockRestore();
    }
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
