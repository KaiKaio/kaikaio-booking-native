import React, { useEffect } from 'react';
import { StyleProp, TextInput, TextStyle } from 'react-native';
import Animated, {
  Easing,
  useAnimatedProps,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

type AnimatedNumberProps = {
  value: number;
  /** 动画时长（ms），0 表示直接跳变 */
  duration?: number;
  /** 小数位数，默认 2 */
  precision?: number;
  style?: StyleProp<TextStyle>;
};

// Reanimated 4 未从包入口导出具名 AnimatedTextInput，
// 按官方推荐用 createAnimatedComponent 包装 TextInput 得到可动画组件；
// 模块顶层只创建一次，避免每次渲染重建组件类型。
type AnimatedNumberInputProps = React.ComponentProps<typeof TextInput> & {
  animatedProps?: { text?: string };
};
const AnimatedTextInput = Animated.createAnimatedComponent(
  TextInput
) as unknown as React.ComponentType<AnimatedNumberInputProps>;

/**
 * 数字滚动文本：value 变化时以 timing 动画平滑过渡到新值。
 * 动画与格式化（toFixed）都在 UI 线程完成：shared value 经 useAnimatedProps
 * 派生出 { text } 并经 animatedProps 下发到 TextInput 的原生 text prop，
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
  const animatedProps = useAnimatedProps(
    () => ({ text: animated.value.toFixed(precision) }),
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

  return (
    <AnimatedTextInput
      style={style}
      editable={false}
      pointerEvents="none"
      animatedProps={animatedProps}
    />
  );
};

export default React.memo(AnimatedNumber);
