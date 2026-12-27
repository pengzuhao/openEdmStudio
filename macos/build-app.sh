#!/usr/bin/env bash
set -euo pipefail

export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_NAME="OpenEdmStudio"
APP_BUNDLE="$SCRIPT_DIR/${APP_NAME}.app"
INSTALL_PATH="/Applications/${APP_NAME}.app"
TMP_BUILD="/tmp/openedmstudio-macos-build"

rm -rf "$TMP_BUILD" "$APP_BUNDLE"
mkdir -p "$TMP_BUILD/AppIcon.iconset" "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources"

echo "[1/4] Generating Retina AppIcon.icns..."
swift "$SCRIPT_DIR/gen-icon.swift" "$TMP_BUILD/icon_1024.png"
for sz in 16 32 128 256 512; do
  sips -z "$sz" "$sz" "$TMP_BUILD/icon_1024.png" --out "$TMP_BUILD/AppIcon.iconset/icon_${sz}x${sz}.png" >/dev/null
  sz2=$((sz * 2))
  sips -z "$sz2" "$sz2" "$TMP_BUILD/icon_1024.png" --out "$TMP_BUILD/AppIcon.iconset/icon_${sz}x${sz}@2x.png" >/dev/null
done
iconutil -c icns "$TMP_BUILD/AppIcon.iconset" -o "$APP_BUNDLE/Contents/Resources/AppIcon.icns"

echo "[2/4] Compiling native arm64 Swift binary..."
swiftc \
  -O \
  -parse-as-library \
  -framework Cocoa \
  -framework WebKit \
  -module-cache-path "$TMP_BUILD/modcache" \
  "$SCRIPT_DIR/OpenEdmStudioApp.swift" \
  -o "$APP_BUNDLE/Contents/MacOS/${APP_NAME}"

echo "[3/4] Writing Info.plist & ad-hoc signing..."
cat > "$APP_BUNDLE/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleDisplayName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleIdentifier</key>
  <string>com.openedmstudio.desktop</string>
  <key>CFBundleVersion</key>
  <string>1.0.0</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleExecutable</key>
  <string>${APP_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
  <key>OpenEdmStudioProjectDir</key>
  <string>${PROJECT_DIR}</string>
</dict>
</plist>
EOF

codesign --force --deep --sign - "$APP_BUNDLE"

echo "[4/4] Installing to $INSTALL_PATH ..."
rm -rf "$INSTALL_PATH"
cp -R "$APP_BUNDLE" "$INSTALL_PATH"
rm -rf "$TMP_BUILD"

echo "DONE: $APP_BUNDLE"
echo "INSTALLED: $INSTALL_PATH"
