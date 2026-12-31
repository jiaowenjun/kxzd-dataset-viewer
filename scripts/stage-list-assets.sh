#!/usr/bin/env bash
# Called before the atomic switch. All generated files belong to the new release.
set -euo pipefail
remote=$1
stage=$2
release=$3
worker=$4
scans=${5:-}
runtime=/opt/kxzd-list-assets/runtime-v1
target="/opt/kxzd-list-assets/workers/$release"
ssh "$remote" "test -x '$runtime/node' && mkdir -p '$target'"
rsync -r "$worker/" "$remote:$target/"
ssh "$remote" bash -s -- "$stage" "$runtime" "$target" "$scans" <<'REMOTE'
set -eu
site=$1; runtime=$2; worker=$3; scans=${4:-}
if [[ ! -e "$site/images/original" && ! -L "$site/images/original" ]]; then
  test -d "$scans"
  ln -s "$scans" "$site/images/original"
fi
test -d "$site/images/original"
chmod 644 "$worker/worker.mjs" "$worker/list_assets.py"
# cp -al gives this release its own directory. Never chmod/chown its linked files.
test ! -L "$site/list-assets"
mkdir -p "$site/list-assets"
chown www-data:www-data "$site/list-assets"
chmod 755 "$site/list-assets"
cd "$site"
runuser -u www-data -- env PYTHONPATH="$runtime/python" "$runtime/node" "$worker/worker.mjs" all "$site"
test -s "$site/list-assets/corrections.css"
test -s "$site/list-assets/pua.css"
test -n "$(find "$site/list-assets" -maxdepth 1 -type f -name 'detail-p*.json' -size +0c -print -quit)"
REMOTE
