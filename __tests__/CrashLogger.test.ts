import { initCrashLogger, loadCrashLogs } from '../utils/crashLogger';

const mockStorage = new Map<string, string>();

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (key: string) => (mockStorage.has(key) ? mockStorage.get(key)! : null)),
    setItem: jest.fn(async (key: string, value: string) => {
      mockStorage.set(key, value);
    }),
    removeItem: jest.fn(async (key: string) => {
      mockStorage.delete(key);
    }),
  },
}));

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    expoConfig: { version: '0.0.0-test' },
  },
}));

const globalAny = global as any;
const originalErrorUtils = globalAny.ErrorUtils;
const originalAddEventListener = globalAny.addEventListener;

type UnhandledRejectionHandler = (event: {
  reason?: unknown;
  preventDefault?: () => void;
}) => void;

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

describe('crashLogger', () => {
  beforeEach(() => {
    mockStorage.clear();
    globalAny.ErrorUtils = {
      getGlobalHandler: jest.fn(),
      setGlobalHandler: jest.fn(),
    };
    globalAny.addEventListener = undefined;
  });

  afterEach(() => {
    globalAny.ErrorUtils = originalErrorUtils;
    if (originalAddEventListener === undefined) {
      delete globalAny.addEventListener;
    } else {
      globalAny.addEventListener = originalAddEventListener;
    }
    jest.restoreAllMocks();
  });

  it('ErrorUtils 全局处理器记录 fatal 日志并链式调用前一个处理器', async () => {
    const error = new Error('boom');
    const prevHandler = jest.fn();
    const setGlobalHandler = jest.fn();
    globalAny.ErrorUtils = {
      getGlobalHandler: jest.fn(() => prevHandler),
      setGlobalHandler,
    };

    initCrashLogger();

    expect(setGlobalHandler).toHaveBeenCalledTimes(1);
    const handler = setGlobalHandler.mock.calls[0][0] as (
      error: unknown,
      isFatal?: boolean,
    ) => void;
    handler(error, true);
    await flushAsync();

    const logs = await loadCrashLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      kind: 'fatal',
      message: 'Error: boom',
      appVersion: '0.0.0-test',
    });
    expect(prevHandler).toHaveBeenCalledWith(error, true);
  });

  it('unhandledrejection 事件记录 promise 日志并阻止默认告警', async () => {
    // 替换全局 addEventListener 捕获注册的 handler 后直接调用，
    // 不依赖测试环境是否原生支持 unhandledrejection 事件派发
    let registeredHandler: UnhandledRejectionHandler | undefined;
    const addEventListener = jest.fn((type: string, listener: UnhandledRejectionHandler) => {
      if (type === 'unhandledrejection') {
        registeredHandler = listener;
      }
    });
    globalAny.addEventListener = addEventListener;

    initCrashLogger();

    expect(addEventListener).toHaveBeenCalledWith('unhandledrejection', expect.any(Function));
    expect(registeredHandler).toBeDefined();

    const preventDefault = jest.fn();
    registeredHandler?.({ reason: new Error('rejected'), preventDefault });
    await flushAsync();

    const logs = await loadCrashLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ kind: 'promise', message: 'Error: rejected' });
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it('非 Error 的 rejection 值走 String() 分支也能记录', async () => {
    let registeredHandler: UnhandledRejectionHandler | undefined;
    globalAny.addEventListener = jest.fn((_type: string, listener: UnhandledRejectionHandler) => {
      registeredHandler = listener;
    });

    initCrashLogger();
    registeredHandler?.({ reason: 'plain rejection' });
    await flushAsync();

    const logs = await loadCrashLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ kind: 'promise', message: 'plain rejection' });
  });

  it('运行时无 addEventListener 时静默降级且 ErrorUtils 处理器仍安装', () => {
    const setGlobalHandler = jest.fn();
    globalAny.ErrorUtils = {
      getGlobalHandler: jest.fn(),
      setGlobalHandler,
    };
    globalAny.addEventListener = undefined;

    expect(() => initCrashLogger()).not.toThrow();
    expect(setGlobalHandler).toHaveBeenCalledTimes(1);
  });
});
