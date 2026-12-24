import React, { useEffect } from 'react';
import { StyleProp, Text, TextStyle } from 'react-native';
import Animated, {
  Easing,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';

type AnimatedNumberProps = {
  value: number;
  /** 动画时长（ms），0 表示直接跳变 */
  duration?: number;
  /** 小数位数，默认 2 */
  precision?: number;
  style?: StyleProp<TextStyle>;
};

// Reanimated 4 未从包入口导出具名 AnimatedText，
// 按官方推荐用 createAnimatedComponent 包装 Text 得到可动画组件；
// 模块顶层只创建一次，避免每次渲染重建组件类型。
type AnimatedNumberTextProps = React.ComponentProps<typeof Text> & {
  text?: SharedValue<string>;
};
const AnimatedText = Animated.createAnimatedComponent(
  Text
) as unknown as React.ComponentType<AnimatedNumberTextProps>;

/**
 * 数字滚动文本：value 变化时以 timing 动画平滑过渡到新值。
 * 动画与格式化（toFixed）都在 UI 线程完成：shared value 经 useDerivedValue
 * 派生出显示文本，通过 AnimatedText 的 text prop 直接下发，
 * 不再每帧回写 JS 线程的 React state。
 * precision 参与派生文本格式化，变化时重新派生（首帧值同样按 precision 格式化）。
 */
const AnimatedNumber: React.FC<AnimatedNumberProps> = ({
  value,
  style,
  duration = 500,
  precision = 2,
}) => {
  const animated = useSharedValue(value);
  const displayText = useDerivedValue(
    () => animated.value.toFixed(precision),
    [precision]
  );

  useEffect(() => {
    if (duration <= 0) {
      animated.value = value;
      return;
    }
    animated.value = withTiming(value, {
      duration,
      easing: Easing.out(Easing.cubic),
    });
  }, [value, duration, animated]);

  return <AnimatedText style={style} text={displayText} />;
};

export default React.memo(AnimatedNumber);
