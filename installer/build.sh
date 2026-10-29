#!/usr/bin/env bash
# Builds a Windows installer (dist/InventoryPOS-Setup-<version>.exe) from Linux or macOS.
# Needs: node/npm, curl, unzip, tar, sha256sum. Downloads (cached in .cache/):
#   - Node.js for Windows from nodejs.org (checksum-verified against the published SHASUMS256.txt)
#   - the better-sqlite3 prebuilt Windows binary (via prebuild-install, from the library's GitHub releases)
#   - NSIS 3.13 (the electron-builder-binaries bundle, which includes a Linux/macOS makensis) to compile the installer
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$HERE")"
CACHE="$HERE/.cache"; BUILD="$HERE/.build"; OUT="$HERE/dist"
NODE_VER="${NODE_VER:-20.20.2}"                 # bundled runtime; must match the ABI of the better-sqlite3 binary fetched below
NSIS_URL="https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis@2.0.4/nsis-bundle-3.13.tar.gz"
NSIS_SHA256="c18e9ad9684cf4c5bbd7b768cbf1b056d40771d7bd9ae1b513346452decf89d2"
VERSION="$(node -p "require('$ROOT/package.json').version")"

rm -rf "$BUILD"; mkdir -p "$CACHE" "$BUILD/stage/app" "$BUILD/stage/node" "$BUILD/stage/launcher" "$OUT"

echo "==> Node.js $NODE_VER for Windows"
ZIP="$CACHE/node-v$NODE_VER-win-x64.zip"
[ -f "$ZIP" ] || curl -fL --progress-bar -o "$ZIP" "https://nodejs.org/dist/v$NODE_VER/node-v$NODE_VER-win-x64.zip"
EXPECT="$(curl -fsSL "https://nodejs.org/dist/v$NODE_VER/SHASUMS256.txt" | awk -v f="node-v$NODE_VER-win-x64.zip" '$2==f {print $1}')"
if [ -z "$EXPECT" ] || ! echo "$EXPECT  $ZIP" | sha256sum -c - >/dev/null; then echo "Node.js checksum mismatch"; exit 1; fi
mkdir -p "$BUILD/node-x"; unzip -q "$ZIP" -d "$BUILD/node-x"
cp "$BUILD/node-x/node-v$NODE_VER-win-x64/node.exe" "$BUILD/node-x/node-v$NODE_VER-win-x64/LICENSE" "$BUILD/stage/node/"

echo "==> NSIS"
if [ ! -x "$CACHE/nsis/nsis-bundle/makensis" ]; then
  mkdir -p "$CACHE/nsis-dl" "$CACHE/nsis"
  [ -f "$CACHE/nsis-dl/nsis-bundle.tar.gz" ] || curl -fL --progress-bar -o "$CACHE/nsis-dl/nsis-bundle.tar.gz" "$NSIS_URL"
  echo "$NSIS_SHA256  $CACHE/nsis-dl/nsis-bundle.tar.gz" | sha256sum -c - >/dev/null || { echo "NSIS bundle checksum mismatch"; exit 1; }
  tar -xzf "$CACHE/nsis-dl/nsis-bundle.tar.gz" -C "$CACHE/nsis"
fi

echo "==> App files"
cp "$ROOT/server.js" "$ROOT/package.json" "$ROOT/package-lock.json" "$BUILD/stage/app/"
cp -r "$ROOT/src" "$ROOT/public" "$BUILD/stage/app/"
rm -f "$BUILD/stage/app/src/seed.js"            # demo data + demo passwords must never ship
( cd "$BUILD/stage/app" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null )
echo "==> Windows build of better-sqlite3 (Node $NODE_VER)"
( cd "$BUILD/stage/app/node_modules/better-sqlite3" && rm -rf build && node ../prebuild-install/bin.js --platform=win32 --arch=x64 --runtime=node --target="$NODE_VER" >/dev/null )
BIN="$BUILD/stage/app/node_modules/better-sqlite3/build/Release/better_sqlite3.node"
[ -f "$BIN" ] || { echo "Windows better-sqlite3 binary missing"; exit 1; }
head -c 2 "$BIN" | grep -q MZ || { echo "better-sqlite3 binary is not a Windows PE file"; exit 1; }
rm -rf "$BUILD/stage/app/node_modules/better-sqlite3/deps" "$BUILD/stage/app/node_modules/better-sqlite3/src"

cp "$HERE/launcher/"* "$BUILD/stage/launcher/"
cp "$HERE/icon.ico" "$BUILD/stage/icon.ico"
# Windows script hosts want CRLF line endings
for f in "$BUILD/stage/launcher/"*; do sed -i 's/\r$//; s/$/\r/' "$f"; done

echo "==> Compiling installer"
"$CACHE/nsis/nsis-bundle/makensis" -V2 -DVERSION="$VERSION" -DSTAGE="$BUILD/stage" -DICON="$HERE/icon.ico" \
  -DOUTFILE="$OUT/InventoryPOS-Setup-$VERSION.exe" "$HERE/inventory-pos.nsi"
( cd "$OUT" && sha256sum "InventoryPOS-Setup-$VERSION.exe" | tee "InventoryPOS-Setup-$VERSION.exe.sha256" )
ls -lh "$OUT/InventoryPOS-Setup-$VERSION.exe"
