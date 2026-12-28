import React, { useEffect, useRef, useState } from 'react';
import { StyleProp, Text, TextStyle } from 'react-native';

type AnimatedNumberProps = {
  value: number;
  /** 动画时长（ms），0 表示直接跳变 */
  duration?: number;
  /** 小数位数，默认 2 */
  precision?: number;
  style?: StyleProp<TextStyle>;
};

// cubic ease-out，与 reanimated 的 Easing.out(Easing.cubic) 等价
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

/**
 * 数字滚动文本：value 变化时以 rAF 滚动平滑过渡到新值。
 *
 * 实现说明（issue #41，#35 的回归）：
 * 原实现用 createAnimatedComponent(TextInput) + useAnimatedProps 在 UI 线程写
 * 原生 text。reanimated 4.3.0 中 PropsFilter 每次 React 渲染都会把
 * animatedProps 的首帧值（initial）作为常规 text prop 重发，叠加动画结束后
 * FORCE_REACT_RENDER_FOR_SETTLED_ANIMATIONS 的 GC setState 重渲染，任何无关
 * 重渲染（如账单列表滚动）都会把原生文本重置为首帧值（首帧时数据未到达则
 * 为空），而 worklet 不会重跑（依赖仅 precision），数值永久消失，直到下次
 * value 变化。
 * 按工单方向 3 降级为普通 Text + JS rAF 滚动：渲染文本是当前显示值的纯
 * 函数，任何重渲染都自然显示正确数值，不存在 React 提交与 UI 线程直写的
 * 双写者竞争。数字仅两位小数、组件只有两个，每帧一次 setState 开销可忽略。
 */
const AnimatedNumber: React.FC<AnimatedNumberProps> = ({
  value,
  style,
  duration = 500,
  precision = 2,
}) => {
  const [displayValue, setDisplayValue] = useState(value);
  // 当前显示值（ref）：动画中途 value 变化时作为新动画起点，避免闭包陈旧
  const displayRef = useRef(value);
  const rafRef = useRef<ReturnType<typeof requestAnimationFrame> | null>(
    null
  );

  useEffect(() => {
    const from = displayRef.current;
    const to = value;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (duration <= 0 || from === to) {
      displayRef.current = to;
      setDisplayValue(to);
      return;
    }
    let start: number | null = null;
    const tick = (ts: number) => {
      if (start === null) start = ts;
      const t = Math.min(1, (ts - start) / duration);
      const v = from + (to - from) * easeOutCubic(t);
      displayRef.current = v;
      setDisplayValue(v);
      if (t < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        rafRef.current = null;
        displayRef.current = to;
        setDisplayValue(to);
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [value, duration]);

  return <Text style={style}>{displayValue.toFixed(precision)}</Text>;
};

export default React.memo(AnimatedNumber);
