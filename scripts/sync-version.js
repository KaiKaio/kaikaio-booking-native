const fs = require('fs');
const path = require('path');

// Read package.json
const packageJsonPath = path.join(__dirname, '..', 'package.json');
const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
const version = packageJson.version;

console.log(`Syncing version ${version} to native projects...`);

// 1. Update Android build.gradle
const androidBuildGradlePath = path.join(__dirname, '..', 'android', 'app', 'build.gradle');
if (fs.existsSync(androidBuildGradlePath)) {
  let gradleContent = fs.readFileSync(androidBuildGradlePath, 'utf8');
  // Regex to match versionName "..."
  const versionNameRegex = /versionName\s+"[^"]+"/g;
  
  if (versionNameRegex.test(gradleContent)) {
    gradleContent = gradleContent.replace(versionNameRegex, `versionName "${version}"`);
    fs.writeFileSync(androidBuildGradlePath, gradleContent, 'utf8');
    console.log(`✅ Updated Android versionName to ${version}`);
  } else {
    console.warn('⚠️  Could not find versionName in android/app/build.gradle');
  }
} else {
  console.error('❌ android/app/build.gradle not found');
}

// 2. Update iOS project.pbxproj
// We look for MARKETING_VERSION = ...;
const iosProjectPath = path.join(__dirname, '..', 'ios', 'Kaikaio.xcodeproj', 'project.pbxproj');
if (fs.existsSync(iosProjectPath)) {
  let pbxContent = fs.readFileSync(iosProjectPath, 'utf8');
  // Regex to match MARKETING_VERSION = ...;
  const marketingVersionRegex = /MARKETING_VERSION = [^;]+;/g;
  
  if (marketingVersionRegex.test(pbxContent)) {
    pbxContent = pbxContent.replace(marketingVersionRegex, `MARKETING_VERSION = ${version};`);
    fs.writeFileSync(iosProjectPath, pbxContent, 'utf8');
    console.log(`✅ Updated iOS MARKETING_VERSION to ${version}`);
  } else {
    console.warn('⚠️  Could not find MARKETING_VERSION in project.pbxproj');
  }
} else {
  console.error('❌ ios/Kaikaio.xcodeproj/project.pbxproj not found');
}

// 3. Update app.json top-level version
const appJsonPath = path.join(__dirname, '..', 'app.json');
if (fs.existsSync(appJsonPath)) {
  const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  appJson.version = version;
  fs.writeFileSync(appJsonPath, `${JSON.stringify(appJson, null, 2)}\n`, 'utf8');
  console.log(`✅ Updated app.json version to ${version}`);
} else {
  console.warn('⚠️  app.json not found, skipped');
}

// 4. Update iOS Info.plist CFBundleShortVersionString
const iosInfoPlistPath = path.join(__dirname, '..', 'ios', 'Kaikaio', 'Info.plist');
if (fs.existsSync(iosInfoPlistPath)) {
  let plistContent = fs.readFileSync(iosInfoPlistPath, 'utf8');
  const shortVersionRegex = /(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]+(<\/string>)/;

  if (shortVersionRegex.test(plistContent)) {
    plistContent = plistContent.replace(shortVersionRegex, `$1${version}$2`);
    fs.writeFileSync(iosInfoPlistPath, plistContent, 'utf8');
    console.log(`✅ Updated iOS CFBundleShortVersionString to ${version}`);
  } else {
    console.warn('⚠️  Could not find CFBundleShortVersionString in ios/Kaikaio/Info.plist');
  }
} else {
  console.warn('⚠️  ios/Kaikaio/Info.plist not found, skipped');
}
