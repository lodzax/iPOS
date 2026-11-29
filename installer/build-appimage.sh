#!/usr/bin/env bash
# Builds a Linux AppImage (dist/InventoryPOS-<version>-x86_64.AppImage) on Linux x86_64.
# Needs: node/npm, curl, tar, xz, sha256sum, mksquashfs (squashfs-tools). Downloads (cached in .cache/):
#   - Node.js for Linux from nodejs.org (checksum-verified against the published SHASUMS256.txt)
#   - the better-sqlite3 prebuilt Linux binary (via prebuild-install)
#   - the AppImage type-2 runtime (AppImage/type2-runtime); its SHA-256 is pinned below
# An AppImage is that runtime followed by a squashfs image of the app, so appimagetool is not required.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$HERE")"
CACHE="$HERE/.cache"; BUILD="$HERE/.build-appimage"; OUT="$HERE/dist"
NODE_VER="${NODE_VER:-20.20.2}"
RUNTIME_URL="https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64"
RUNTIME_SHA256="${RUNTIME_SHA256:-}"      # set after the first reviewed download; see below
VERSION="$(node -p "require('$ROOT/package.json').version")"
[ "$(uname -m)" = x86_64 ] || { echo "Build on x86_64 Linux"; exit 1; }
command -v mksquashfs >/dev/null || { echo "mksquashfs (squashfs-tools) is required"; exit 1; }

rm -rf "$BUILD"; mkdir -p "$CACHE" "$OUT" "$BUILD/AppDir/usr/app" "$BUILD/AppDir/usr/node"

echo "==> Node.js $NODE_VER for Linux"
TAR="$CACHE/node-v$NODE_VER-linux-x64.tar.xz"
[ -f "$TAR" ] || curl -fL -sS -o "$TAR" "https://nodejs.org/dist/v$NODE_VER/node-v$NODE_VER-linux-x64.tar.xz"
EXPECT="$(curl -fsSL "https://nodejs.org/dist/v$NODE_VER/SHASUMS256.txt" | awk -v f="node-v$NODE_VER-linux-x64.tar.xz" '$2==f {print $1}')"
if [ -z "$EXPECT" ] || ! echo "$EXPECT  $TAR" | sha256sum -c - >/dev/null; then echo "Node.js checksum mismatch"; exit 1; fi
mkdir -p "$BUILD/node-x"; tar -xJf "$TAR" -C "$BUILD/node-x" "node-v$NODE_VER-linux-x64/bin/node" "node-v$NODE_VER-linux-x64/LICENSE"
mkdir -p "$BUILD/AppDir/usr/node/bin"
cp "$BUILD/node-x/node-v$NODE_VER-linux-x64/bin/node" "$BUILD/AppDir/usr/node/bin/"; cp "$BUILD/node-x/node-v$NODE_VER-linux-x64/LICENSE" "$BUILD/AppDir/usr/node/"

echo "==> App files"
APP="$BUILD/AppDir/usr/app"
cp "$ROOT/server.js" "$ROOT/package.json" "$ROOT/package-lock.json" "$APP/"
cp -r "$ROOT/src" "$ROOT/public" "$APP/"
rm -f "$APP/src/seed.js"                         # demo data + demo passwords must never ship
( cd "$APP" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null )
echo "==> Linux build of better-sqlite3 (Node $NODE_VER)"
( cd "$APP/node_modules/better-sqlite3" && rm -rf build && node ../prebuild-install/bin.js --platform=linux --arch=x64 --runtime=node --target="$NODE_VER" --libc=glibc >/dev/null )
BIN="$APP/node_modules/better-sqlite3/build/Release/better_sqlite3.node"
[ -f "$BIN" ] || { echo "Linux better-sqlite3 binary missing"; exit 1; }
head -c 4 "$BIN" | grep -q ELF || { echo "better-sqlite3 binary is not a Linux ELF file"; exit 1; }
rm -rf "$APP/node_modules/better-sqlite3/deps" "$APP/node_modules/better-sqlite3/src"

cp "$HERE/appimage/AppRun" "$BUILD/AppDir/AppRun"; chmod +x "$BUILD/AppDir/AppRun"
cp "$HERE/appimage/inventory-pos.desktop" "$HERE/appimage/inventory-pos.svg" "$BUILD/AppDir/"
cp "$HERE/appimage/inventory-pos.svg" "$BUILD/AppDir/.DirIcon"

echo "==> AppImage runtime"
RT="$CACHE/runtime-x86_64"
[ -f "$RT" ] || curl -fL -sS -o "$RT" "$RUNTIME_URL"
GOT="$(sha256sum "$RT" | awk '{print $1}')"
if [ -n "$RUNTIME_SHA256" ] && [ "$GOT" != "$RUNTIME_SHA256" ]; then echo "AppImage runtime checksum mismatch ($GOT)"; exit 1; fi
echo "    runtime sha256: $GOT"
head -c 4 "$RT" | grep -q ELF || { echo "runtime is not an ELF file"; exit 1; }

echo "==> Packing"
mksquashfs "$BUILD/AppDir" "$BUILD/app.squashfs" -root-owned -noappend -comp gzip -quiet
FILE="$OUT/InventoryPOS-$VERSION-x86_64.AppImage"
cat "$RT" "$BUILD/app.squashfs" > "$FILE"; chmod +x "$FILE"
( cd "$OUT" && sha256sum "$(basename "$FILE")" | tee "$(basename "$FILE").sha256" )
ls -lh "$FILE"
