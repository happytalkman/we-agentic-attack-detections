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
npx electron-packager . OSS \
  --platform=darwin --arch="$arch" \
  --icon=build/OSS.icns \
  --app-bundle-id=com.weagentic.oss-dashboard \
  --out=dist --overwrite \
  --ignore='^/(dist|build/OSS\.iconset|build\.sh|make-icon\.js|README\.md)($|/)'

bundle="$here/dist/OSS-darwin-$arch/OSS.app"
# Changing Electron's Info.plist breaks its signature; Apple silicon refuses to run unsigned code, so sign ad hoc.
codesign --force --deep --sign - "$bundle"

link="$HOME/Desktop/OSS.app"
if [ -e "$link" ] && [ ! -L "$link" ]; then
  echo "바탕화면에 OSS.app이 이미 있어 바로가기를 만들지 않았습니다: $link" >&2
else
  ln -sfn "$bundle" "$link"
  echo "바탕화면 바로가기  $link -> $bundle"
fi
