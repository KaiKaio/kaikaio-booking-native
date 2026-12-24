const fs = require('fs');
const path = require('path');
const {
  applyEnvValues,
  loadEnvFile,
  isDefaultPackageName,
  warnIfDefaultPackageName,
} = require('../scripts/build-android');

describe('scripts/build-android.js', () => {
  it('可正常加载并暴露可测逻辑的具名导出', () => {
    expect(typeof applyEnvValues).toBe('function');
    expect(typeof loadEnvFile).toBe('function');
    expect(typeof isDefaultPackageName).toBe('function');
    expect(typeof warnIfDefaultPackageName).toBe('function');
  });

  it('applyEnvValues 注入 .env 变量但不覆盖已有环境变量', () => {
    const target: Record<string, string | undefined> = {
      PATH: '/usr/bin',
      EXPO_PUBLIC_ALREADY_SET: 'existing',
    };
    const parsed = {
      EXPO_PUBLIC_ALREADY_SET: 'from-env',
      EXPO_PUBLIC_API_BASE_URL: 'https://example.com',
      EXPO_APP_BUILD_VARIANT: 'release',
    };

    const applied = applyEnvValues(parsed, target);

    expect(applied).toBe(2);
    expect(target.EXPO_PUBLIC_ALREADY_SET).toBe('existing');
    expect(target.EXPO_PUBLIC_API_BASE_URL).toBe('https://example.com');
    expect(target.EXPO_APP_BUILD_VARIANT).toBe('release');
  });

  it('loadEnvFile 在 .env 不存在时静默跳过', () => {
    const target: Record<string, string | undefined> = {};
    const missingPath = path.join(__dirname, '__no_such_env_file__');

    expect(loadEnvFile(missingPath, target)).toBe(0);
    expect(Object.keys(target)).toHaveLength(0);
  });

  it('isDefaultPackageName 检测 com.anonymous. 前缀', () => {
    expect(isDefaultPackageName({ android: { package: 'com.anonymous.kaikaio' } })).toBe(true);
    expect(isDefaultPackageName({ android: { package: 'com.kaikaio.booking' } })).toBe(false);
    expect(isDefaultPackageName({ android: {} })).toBe(false);
    expect(isDefaultPackageName({})).toBe(false);
    expect(isDefaultPackageName(null)).toBe(false);
  });

  it('warnIfDefaultPackageName 仅对默认包名输出提示且不阻塞', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(warnIfDefaultPackageName({ android: { package: 'com.anonymous.kaikaio' } })).toBe(true);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('包名仍是 Expo 模板默认值'));

      warnSpy.mockClear();
      expect(warnIfDefaultPackageName({ android: { package: 'com.kaikaio.booking' } })).toBe(false);
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('app.json 的 android.package 与 ios.bundleIdentifier 保持一致', () => {
    const appJson = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', 'app.json'), 'utf8')
    );

    expect(typeof appJson.android.package).toBe('string');
    expect(appJson.android.package.length).toBeGreaterThan(0);
    expect(appJson.android.package).toBe(appJson.ios.bundleIdentifier);
  });
});
