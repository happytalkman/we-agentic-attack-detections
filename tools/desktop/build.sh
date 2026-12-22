#!/usr/bin/env bash
# Builds OSS.app (macOS) and puts a shortcut to it on the Desktop.
set -euo pipefail
cd "$(dirname "$0")"
here=$PWD
repo=$(cd ../.. && pwd)

if [ "$(uname)" != "Darwin" ]; then
  echo "이 스크립트는 macOS용입니다. 다른 OS에서는 'npm start'로 실행하세요." >&2
  exit 1
fi
node_bin=$(command -v node || true)
if [ -z "$node_bin" ] || ! "$node_bin" -e 'require("node:sqlite")' 2>/dev/null; then
  echo "node:sqlite를 지원하는 Node.js가 필요합니다." >&2
  exit 1
fi

npm install --no-audit --no-fund
npx electron make-icon.js build
iconutil -c icns build/OSS.iconset -o build/OSS.icns

# Finder starts apps without the shell's PATH, so record where Node.js and the repository are.
REPO="$repo" NODE_BIN="$node_bin" node -e '
  require("node:fs").writeFileSync("app-config.json",JSON.stringify({repoRoot:process.env.REPO,node:process.env.NODE_BIN},null,2)+"\n");'

arch=$(uname -m); [ "$arch" = "x86_64" ] && arch=x64
# Ship only main.js, package.json, app-config.json and build/icon.png (the window icon):
# anything else that lands in build/ or this folder stays out of the app.
npx electron-packager . OSS \
  --platform=darwin --arch="$arch" \
  --icon=build/OSS.icns \
  --app-bundle-id=com.weagentic.oss-dashboard \
  --out=dist --overwrite \
  --ignore='^/(dist|build\.sh|make-icon\.js|dashboard-icon\.png|README\.md)($|/)' \
  --ignore='^/build/(?!icon\.png$)'

bundle="$here/dist/OSS-darwin-$arch/OSS.app"
# Changing Electron's Info.plist breaks its signature; Apple silicon refuses to run unsigned code, so sign ad hoc.
codesign --force --deep --sign - "$bundle"

# Put the app itself on the Desktop: a real bundle shows its icon without an alias arrow and opens with a double-click.
# Replace only an earlier link or an OSS.app this script built (same bundle id); leave anything else alone.
target="$HOME/Desktop/OSS.app"
built_here() {
  [ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$1/Contents/Info.plist" 2>/dev/null)" = "com.weagentic.oss-dashboard" ]
}
if [ -L "$target" ] || { [ -d "$target" ] && built_here "$target"; }; then
  rm -rf "$target"
fi
if [ -e "$target" ]; then
  echo "바탕화면에 다른 OSS.app이 있어 설치하지 않았습니다: $target (빌드 결과: $bundle)" >&2
  exit 1
fi
mv "$bundle" "$target"
rm -rf "$here/dist"
# Tell Launch Services about the new bundle so Finder shows the new icon right away.
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$target" || true
echo "바탕화면 앱  $target"
