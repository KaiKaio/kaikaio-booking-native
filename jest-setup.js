import 'react-native-gesture-handler/jestSetup';
const { jest } = require('@jest/globals');

// Mock react-native-worklets：Jest 环境无 native 模块，避免 Reanimated 4 初始化时抛出
// WorkletsError（Native part of Worklets doesn't seem to be initialized）。
// 需要覆盖 react-native-reanimated 内部从 react-native-worklets 导入的所有符号。
jest.mock('react-native-worklets', () => ({
  RuntimeKind: { ReactNative: 1, UI: 2, Worker: 3 },
  runOnUI: (fn) => fn,
  runOnJS: (fn) => fn,
  runOnUISync: (fn, ...args) => fn(...args),
  runOnRuntime: (fn) => fn,
  executeOnUIRuntimeSync: (fn, ...args) => fn(...args),
  scheduleOnUI: (fn, ...args) => fn(...args),
  scheduleOnRN: (fn, ...args) => fn(...args),
  createWorkletRuntime: () => ({}),
  getUIRuntimeHolder: () => ({}),
  getUISchedulerHolder: () => ({}),
  UIRuntimeId: 'UIRuntimeId',
  createRuntime: () => ({}),
  createSerializable: (value) => value,
  createShareable: (value) => value,
  createSynchronizable: (value) => value,
  makeShareable: (value) => value,
  makeShareableCloneRecursive: (value) => value,
  makeShareableCloneOnUIRecursive: (value) => value,
  isWorkletFunction: (value) => typeof value === 'function',
  isShareable: () => false,
  isSynchronizable: () => false,
  serializableMappingCache: new Map(),
  shareableMappingCache: new Map(),
  WorkletsModule: null,
  callMicrotasks: () => {},
  useSharedValue: (initial) => ({ value: initial }),
  useAnimatedStyle: () => ({}),
  useAnimatedProps: () => ({}),
  interpolate: () => '0%',
  withSpring: (v) => v,
  withTiming: (v) => v,
  withDelay: (_d, v) => v,
  FadeIn: { duration: () => ({}) },
  FadeInDown: { duration: () => ({}) },
  FadeOut: { duration: () => ({}) },
  FadeOutDown: { duration: () => ({}) },
  LinearTransition: { duration: () => ({}) },
}));
// Mock expo-constants
jest.mock('expo-constants', () => ({
  statusBarHeight: 20,
  manifest: {},
  expoConfig: {},
  expoGoConfig: {},
  easConfig: {},
}));

// Mock @react-navigation/native-stack
jest.mock('@react-navigation/native-stack', () => {
  const React = require('react');
  const mockNavigation = {
    navigate: jest.fn(),
    replace: jest.fn(),
    goBack: jest.fn(),
    push: jest.fn(),
    pop: jest.fn(),
    addListener: jest.fn(() => () => {}),
  };
  return {
    createNativeStackNavigator: () => ({
      Navigator: ({ children }) => React.createElement('View', {}, children),
      Screen: ({ component, children }) => {
        if (component) {
          return React.createElement(component, { navigation: mockNavigation });
        }
        return children;
      },
    }),
  };
});

// Mock @react-navigation/native
jest.mock('@react-navigation/native', () => {
  const actual = jest.requireActual('@react-navigation/native');
  return {
    ...actual,
    useNavigation: () => ({
      navigate: jest.fn(),
      goBack: jest.fn(),
      setOptions: jest.fn(),
      addListener: jest.fn(() => () => {}),
      isFocused: jest.fn(() => true),
    }),
    useRoute: () => ({
      params: {},
      key: 'test-key',
      name: 'test-screen',
    }),
  };
});

// Mock @react-navigation/bottom-tabs
jest.mock('@react-navigation/bottom-tabs', () => {
  const React = require('react');
  return {
    createBottomTabNavigator: () => ({
      Navigator: ({ children }) => React.createElement('View', {}, children),
      Screen: ({ component, children }) => {
        if (component) {
          return React.createElement(component, {});
        }
        return children;
      },
    }),
  };
});

// Mock @react-navigation/elements to avoid SafeAreaProviderCompat issues
jest.mock('@react-navigation/elements', () => {
  const actual = jest.requireActual('@react-navigation/elements');
  return {
    ...actual,
    SafeAreaProviderCompat: ({ children }) => children,
  };
});

// Mock expo-modules-core
jest.mock('expo-modules-core', () => ({
  requireNativeModule: jest.fn(),
  requireOptionalNativeModule: jest.fn(),
  requireNativeViewManager: jest.fn(),
  EventEmitter: jest.fn(() => ({
    addListener: jest.fn(),
    removeListener: jest.fn(),
  })),
  NativeModulesProxy: {},
  ProxyNativeModule: {},
  createPermissionHook: (_options) => ({
    status: 'granted',
    granted: true,
    request: jest.fn(() => Promise.resolve({ status: 'granted', granted: true })),
  }),
}));

// Mock expo-image-picker
jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted', granted: true })),
  requestCameraPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted', granted: true })),
  launchImageLibraryAsync: jest.fn(() => Promise.resolve({ canceled: true, assets: [] })),
  launchCameraAsync: jest.fn(() => Promise.resolve({ canceled: true, assets: [] })),
}));

// Mock expo-image-manipulator
jest.mock('expo-image-manipulator', () => {
  const manipulator = {
    resize: jest.fn(() => manipulator),
    rotate: jest.fn(() => manipulator),
    flip: jest.fn(() => manipulator),
    crop: jest.fn(() => manipulator),
    renderAsync: jest.fn(() => Promise.resolve({
      uri: 'mock://image',
      width: 100,
      height: 100,
      saveAsync: jest.fn(() => Promise.resolve({ uri: 'mock://saved-image' })),
    })),
  };
  return {
    ImageManipulator: { manipulate: jest.fn(() => manipulator) },
    SaveFormat: { JPEG: 'jpeg', PNG: 'png', WEBP: 'webp' },
    manipulateAsync: jest.fn(() => Promise.resolve({ uri: 'mock://image' })),
  };
});

// Mock expo-notifications
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  cancelAllScheduledNotificationsAsync: jest.fn(() => Promise.resolve()),
  getPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted', granted: true })),
  requestPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted', granted: true })),
  scheduleNotificationAsync: jest.fn(() => Promise.resolve('mock-notification-id')),
  SchedulableTriggerInputTypes: { DAILY: 'daily', HOURLY: 'hourly', MINUTES: 'minutes', SECONDLY: 'secondly', DATE: 'date' },
  getExpoPushTokenAsync: jest.fn(() => Promise.resolve({ data: 'mock-token' })),
  getDevicePushTokenAsync: jest.fn(() => Promise.resolve({ data: 'mock-token' })),
}));

// Mock expo-clipboard
jest.mock('expo-clipboard', () => ({
  getStringAsync: jest.fn(() => Promise.resolve('')),
  setStringAsync: jest.fn(() => Promise.resolve()),
  addClipboardListener: jest.fn(() => ({ remove: jest.fn() })),
  removeClipboardListener: jest.fn(),
}));

// Mock expo-image
jest.mock('expo-image', () => {
  const React = require('react');
  const View = require('react-native').View;
  return {
    Image: (props) => React.createElement(View, props),
  };
});

// Mock react-native-safe-area-context
jest.mock('react-native-safe-area-context', () => {
  const React = require('react');
  const MOCK_INITIAL_METRICS = {
    frame: { x: 0, y: 0, width: 0, height: 0 },
    insets: { top: 0, left: 0, right: 0, bottom: 0 },
  };
  
  const Context = React.createContext(MOCK_INITIAL_METRICS);
  Context.displayName = 'SafeAreaContext'; // 方便调试

  return {
    __esModule: true,
    default: MOCK_INITIAL_METRICS,
    SafeAreaProvider: ({ children }) => children,
    SafeAreaView: ({ children }) => React.createElement(require('react-native').View, {}, children),
    useSafeAreaInsets: jest.fn(() => MOCK_INITIAL_METRICS.insets),
    useSafeAreaFrame: jest.fn(() => MOCK_INITIAL_METRICS.frame),
    SafeAreaContext: Context,
    initialWindowMetrics: MOCK_INITIAL_METRICS,
  };
});

// Mock @react-native-async-storage/async-storage
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

// Mock @sentry/react-native：jest 环境无 native 部分，且 utils/sentry.ts 在模块顶层
// 就调用 reactNavigationIntegration()/feedbackIntegration()，mock 必须提供这些工厂函数。
jest.mock('@sentry/react-native', () => ({
  init: jest.fn(),
  wrap: (app) => app,
  reactNavigationIntegration: jest.fn(() => ({
    name: 'react-navigation',
    registerNavigationContainer: jest.fn(),
  })),
  feedbackIntegration: jest.fn(() => ({ name: 'feedback' })),
  setUser: jest.fn(),
  captureException: jest.fn(),
  captureMessage: jest.fn(),
  showFeedbackWidget: jest.fn(),
  // 性能埋点（perfTracing）依赖的 span API：透传回调 / 返回空 span
  startSpan: jest.fn((_ctx, fn) => fn()),
  startSpanManual: jest.fn((_ctx, fn) => fn()),
  startInactiveSpan: jest.fn(() => ({
    end: jest.fn(),
    setStatus: jest.fn(),
    setAttribute: jest.fn(),
  })),
  setMeasurement: jest.fn(),
}));

// Mock @sentry/react-native 的反馈弹窗载体：深层路径为 ESM 源码，jest 默认不转译
// node_modules 下的 @sentry，且根 mock 覆盖不到子路径导入。
jest.mock('@sentry/react-native/dist/js/feedback/FeedbackWidgetProvider', () => ({
  FeedbackWidgetProvider: ({ children }) => children,
}));

// Mock expo-secure-store（包内无官方 mock，手写内存实现）
jest.mock('expo-secure-store', () => {
  const store = new Map();
  return {
    getItemAsync: jest.fn(async key => (store.has(key) ? store.get(key) : null)),
    setItemAsync: jest.fn(async (key, value) => { store.set(key, value); }),
    deleteItemAsync: jest.fn(async key => { store.delete(key); }),
    getAllKeysAsync: jest.fn(async () => [...store.keys()]),
    AVAILABILITY: 1,
    getItemAvailability: jest.fn(async () => 1),
  };
});
