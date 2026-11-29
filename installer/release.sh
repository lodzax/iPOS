#!/usr/bin/env bash
# Publishes a GitHub Release for the version in package.json and uploads every installer in installer/dist for it.
# Run it after `git push`. The GitHub login is taken from git's own credential helper (the one `git push` uses) and is never printed.
# Release notes: installer/release-notes-<version>.md
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$HERE")"
REPO="${REPO:-lodzax/iPOS}"
VERSION="$(node -p "require('$ROOT/package.json').version")"
TAG="v$VERSION"
NOTES="$HERE/release-notes-$VERSION.md"
[ -f "$NOTES" ] || { echo "Missing $NOTES"; exit 1; }
ASSETS=("$HERE/dist/InventoryPOS-Setup-$VERSION.exe" "$HERE/dist/InventoryPOS-$VERSION-x86_64.AppImage")
for a in "${ASSETS[@]}"; do [ -f "$a" ] || { echo "Missing $a (build it first)"; exit 1; }; done

cd "$ROOT"
git tag -a "$TAG" -m "Inventory POS $VERSION" 2>/dev/null || echo "tag $TAG already exists locally"
GIT_TERMINAL_PROMPT=0 git push origin "$TAG"

TOKEN="$(printf 'protocol=https\nhost=github.com\n\n' | GIT_TERMINAL_PROMPT=0 git credential fill | sed -n 's/^password=//p')"
[ -n "$TOKEN" ] || { echo "No stored GitHub login found"; exit 1; }
api() { curl -sS -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" "$@"; }

BODY="$(python3 -I -c "import json,sys;print(json.dumps({'tag_name':sys.argv[1],'name':'Inventory POS '+sys.argv[2],'body':open(sys.argv[3]).read(),'draft':False,'prerelease':False,'make_latest':'true'}))" "$TAG" "$VERSION" "$NOTES")"
RESP="$(api -X POST "https://api.github.com/repos/$REPO/releases" -d "$BODY")"
RID="$(printf '%s' "$RESP" | python3 -I -c "import json,sys;d=json.load(sys.stdin);print(d.get('id',''))")"
if [ -z "$RID" ]; then printf '%s' "$RESP" | python3 -I -c "import json,sys;d=json.load(sys.stdin);print('Release failed:',d.get('message'),d.get('errors',''))"; exit 1; fi
echo "release id: $RID"

for ASSET in "${ASSETS[@]}"; do
  UP="$(api -X POST -H "Content-Type: application/octet-stream" --data-binary @"$ASSET" "https://uploads.github.com/repos/$REPO/releases/$RID/assets?name=$(basename "$ASSET")")"
  printf '%s' "$UP" | python3 -I -c "import json,sys;d=json.load(sys.stdin);print('asset:',d.get('name'),d.get('size'),'bytes','state:',d.get('state'),d.get('message',''))"
done
printf '%s' "$RESP" | python3 -I -c "import json,sys;print('url:',json.load(sys.stdin).get('html_url'))"
