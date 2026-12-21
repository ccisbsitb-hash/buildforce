#!/usr/bin/env bash
# Build the BuildForce Android APK (Capacitor).
#
#   Requirements: Node.js 24+, Java 21, Android SDK (ANDROID_HOME or ANDROID_SDK_ROOT), internet access for Gradle.
#   Usage:        npm run android:apk
#   Optional:     BUILDFORCE_URL=https://yourcompany.vercel.app npm run android:apk   (pre-fills the server address)
#
#   Output:       dist/buildforce.apk  (+ dist/buildforce-<version>.apk) — upload it to a GitHub Release.
#
#   Signing: the APK is signed with the release key in android/keystore.properties. If that file does not exist,
#   a new key is generated in android/buildforce-release.jks. BACK UP THESE TWO FILES: every future update must be
#   signed with the same key, otherwise phones refuse to install the update over the old app.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)

VERSION=$(node -p "require('./package.json').version")
echo "▶ Building BuildForce Android v$VERSION"

# 1. Version → User-Agent (the web app compares it with the latest GitHub release to show "Update available")
node -e "
const fs=require('fs');const f='capacitor.config.json';const c=JSON.parse(fs.readFileSync(f,'utf8'));
c.android=c.android||{};c.android.appendUserAgent='BuildForceAndroid/$VERSION';fs.writeFileSync(f,JSON.stringify(c,null,2)+'\n');"

# 2. Optional default server address shown on first launch
if [ -n "${BUILDFORCE_URL:-}" ]; then
  node -e "require('fs').writeFileSync('mobile/www/config.js', '// Default system address pre-filled on first launch (set by scripts/build-apk.sh)\nwindow.BUILDFORCE_DEFAULT_URL = ' + JSON.stringify(process.argv[1]) + ';\n')" "$BUILDFORCE_URL"
fi

# 3. Release signing key
if [ ! -f android/keystore.properties ]; then
  echo "▶ No android/keystore.properties found — generating a new release key"
  PASS=$(node -e "console.log(require('crypto').randomBytes(18).toString('base64url'))")
  keytool -genkeypair -v -keystore android/buildforce-release.jks -alias buildforce -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$PASS" -keypass "$PASS" -dname "CN=BuildForce, OU=Mobile, O=BuildForce, C=PH" >/dev/null 2>&1
  printf 'storeFile=buildforce-release.jks\nstorePassword=%s\nkeyAlias=buildforce\nkeyPassword=%s\n' "$PASS" "$PASS" > android/keystore.properties
  echo "  ⚠  Created android/buildforce-release.jks and android/keystore.properties — BACK THEM UP and never commit them."
fi

# 4. Copy launcher + config into the native project
npx cap sync android

# 5. Build
if [ -z "${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}" ]; then echo "✖ Set ANDROID_HOME to your Android SDK folder"; exit 1; fi
( cd android && ./gradlew --no-daemon assembleRelease )

mkdir -p dist
APK=android/app/build/outputs/apk/release/app-release.apk
cp "$APK" dist/buildforce.apk
cp "$APK" "dist/buildforce-$VERSION.apk"
echo "✔ APK ready: dist/buildforce.apk ($(du -h dist/buildforce.apk | cut -f1))"
echo "  Next: create a GitHub Release tagged v$VERSION and attach dist/buildforce.apk (see docs/APK_INSTALL.md)."
