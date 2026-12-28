const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const dotenv = require('dotenv');

const DEFAULT_ANDROID_PACKAGE_PREFIX = 'com.anonymous.';

/**
 * 将解析后的 .env 键值注入目标环境，且不覆盖已存在的环境变量。
 * 返回实际写入的键数量。
 */
function applyEnvValues(parsed, targetEnv = process.env) {
  let applied = 0;
  for (const key of Object.keys(parsed)) {
    if (targetEnv[key] === undefined) {
      targetEnv[key] = parsed[key];
      applied++;
    }
  }
  return applied;
}

/**
 * 加载指定 .env 文件；文件不存在时静默跳过（等价原脚本 `[ -f ../.env ] && . ../.env`）。
 */
function loadEnvFile(envPath, targetEnv = process.env) {
  if (!fs.existsSync(envPath)) return 0;
  const parsed = dotenv.parse(fs.readFileSync(envPath, 'utf8'));
  return applyEnvValues(parsed, targetEnv);
}

/**
 * 检测 app.json 的 android.package 是否仍是 Expo 模板默认值（com.anonymous. 前缀）。
 */
function isDefaultPackageName(appJson) {
  const pkg = appJson && appJson.android && appJson.android.package;
  return typeof pkg === 'string' && pkg.startsWith(DEFAULT_ANDROID_PACKAGE_PREFIX);
}

/**
 * 包名仍是默认值时输出提示（仅警告，不阻塞构建）。
 */
function warnIfDefaultPackageName(appJson) {
  const isDefault = isDefaultPackageName(appJson);
  if (isDefault) {
    console.warn('包名仍是 Expo 模板默认值，正式发布前需更换（见 issue #22）');
  }
  return isDefault;
}

function main() {
  const rootDir = path.join(__dirname, '..');

  loadEnvFile(path.join(rootDir, '.env'));

  // 本机 Android SDK 仅安装 CMake 3.31.6，避免 react-native-worklets 默认要求 3.22.1
  // 本次构建不做 Sentry sourcemap 上传，跳过 sentry-cli 上传任务
  applyEnvValues(
    {
      CMAKE_VERSION: '3.31.6',
      SENTRY_DISABLE_AUTO_UPLOAD: 'true',
    },
    process.env
  );

  try {
    const appJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'app.json'), 'utf8'));
    warnIfDefaultPackageName(appJson);
  } catch {
    console.warn('读取 app.json 失败，跳过包名检查');
  }

  const isWin = process.platform === 'win32';

  const syncVersionResult = spawnSync('npm', ['run', 'sync-version'], {
    stdio: 'inherit',
    cwd: rootDir,
    shell: isWin,
  });
  if (syncVersionResult.error || syncVersionResult.status !== 0) {
    if (syncVersionResult.error) console.error(syncVersionResult.error);
    process.exit(syncVersionResult.status || 1);
  }

  const linkFontsResult = spawnSync('npm', ['run', 'link-fonts'], {
    stdio: 'inherit',
    cwd: rootDir,
    shell: isWin,
  });
  if (linkFontsResult.error || linkFontsResult.status !== 0) {
    if (linkFontsResult.error) console.error(linkFontsResult.error);
    process.exit(linkFontsResult.status || 1);
  }

  const gradleCommand = isWin ? 'gradlew.bat' : './gradlew';
  const gradleResult = spawnSync(gradleCommand, ['assembleRelease'], {
    stdio: 'inherit',
    cwd: path.join(rootDir, 'android'),
    shell: isWin,
  });
  if (gradleResult.error || gradleResult.status !== 0) {
    if (gradleResult.error) console.error(gradleResult.error);
    process.exit(gradleResult.status || 1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  applyEnvValues,
  loadEnvFile,
  isDefaultPackageName,
  warnIfDefaultPackageName,
};
