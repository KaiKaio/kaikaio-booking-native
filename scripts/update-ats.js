const fs = require('fs');
const path = require('path');
require('dotenv').config();

const variant = (process.env.EXPO_APP_BUILD_VARIANT || '').trim().toLowerCase();
const envProductionPath = path.join(__dirname, '..', '.env.production');
const isRelease =
  variant === 'release' ||
  variant === 'production' ||
  (!variant && fs.existsSync(envProductionPath));

const infoPlistPath = path.join(__dirname, '../ios/Kaikaio/Info.plist');
let content = fs.readFileSync(infoPlistPath, 'utf8');

const startMarker = '<key>NSAppTransportSecurity</key>';

// 定位顶层 key 及其紧随的 <dict> 块范围
function findAtsRange(text) {
  const keyIndex = text.indexOf(startMarker);
  if (keyIndex === -1) return null;

  const dictStart = text.indexOf('<dict>', keyIndex + startMarker.length);
  if (dictStart === -1) return null;

  let depth = 0;
  let i = dictStart;
  while (i < text.length) {
    const open = text.indexOf('<dict>', i);
    const close = text.indexOf('</dict>', i);
    if (close === -1) return null;
    if (open !== -1 && open < close) {
      depth++;
      i = open + 6;
    } else {
      depth--;
      i = close + 7;
      if (depth === 0) return { start: keyIndex, end: i };
    }
  }
  return null;
}

function removeRange(text, range) {
  let start = range.start;
  while (start > 0 && (text[start - 1] === ' ' || text[start - 1] === '\t')) {
    start--;
  }
  let end = range.end;
  if (text[end] === '\r') end++;
  if (text[end] === '\n') end++;
  return text.slice(0, start) + text.slice(end);
}

const existing = findAtsRange(content);

if (isRelease) {
  // Release/production：直接移除整个 ATS 块，iOS 默认即严格 HTTPS
  if (existing) {
    content = removeRange(content, existing);
    fs.writeFileSync(infoPlistPath, content);
    console.log('已移除 NSAppTransportSecurity（Release 严格 ATS，仅允许 HTTPS）');
  } else {
    console.log('NSAppTransportSecurity 已移除（Release 严格 ATS，仅允许 HTTPS）');
  }
  process.exit(0);
}

// dev：保持现有行为，允许当前 API IP 的 http 例外
const ip = process.env.EXPO_PUBLIC_API_BASE_URL?.match(/https?:\/\/([^:/]+)/)?.[1];

if (!ip) {
  console.log('未找到 IP 地址，跳过 ATS 配置');
  process.exit(0);
}

const atsConfig = `    <key>NSAppTransportSecurity</key>
    <dict>
      <key>NSAllowsArbitraryLoads</key>
      <true/>
      <key>NSAllowsLocalNetworking</key>
      <true/>
      <key>NSExceptionDomains</key>
      <dict>
        <key>${ip}</key>
        <dict>
          <key>NSExceptionAllowsInsecureHTTPLoads</key>
          <true/>
          <key>NSIncludesSubdomains</key>
          <true/>
        </dict>
      </dict>
    </dict>`;

if (existing) {
  content = content.slice(0, existing.start) + atsConfig + content.slice(existing.end);
} else {
  // 不存在时插入到根 </dict> 之前，保证重复执行不会重复插入
  const rootCloseIndex = content.lastIndexOf('</dict>');
  if (rootCloseIndex === -1) {
    console.error('未找到 Info.plist 根 </dict>，无法写入 ATS 配置');
    process.exit(1);
  }
  const lineStart = content.lastIndexOf('\n', rootCloseIndex) + 1;
  content =
    content.slice(0, lineStart) +
    atsConfig +
    '\n' +
    content.slice(lineStart);
}

fs.writeFileSync(infoPlistPath, content);
console.log(`已配置 ATS 允许访问 ${ip}`);
