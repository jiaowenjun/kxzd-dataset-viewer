#!/bin/bash
# Build a viewer release from the locked dataset checkout. Write products to a fresh directory.
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)
dataset=${DATASET_DIR:-../kxzd-dataset}
[[ "$dataset" == /* ]] || dataset="$root/$dataset"
export DATASET_DIR="$dataset"
: "${VIEWER_VERSION:?请指定查看器版本号}"
[[ $VIEWER_VERSION =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]] || { echo "版本号无效" >&2; exit 1; }
out=${1:-var/viewer/$VIEWER_VERSION}
[[ "$out" == /* ]] || out="$root/$out"
scripts="$root/apps/dataset-viewer/scripts/full"
python=${FONT_PYTHON:-${PYTHON:-"$root/var/venvs/dataset-web/bin/python"}}
if [[ -e "$out" ]]; then
  echo "请指定新的构建目录，已有目录保留：$out" >&2
  exit 1
fi
node "$root/scripts/check-dataset-lock.mjs"
pnpm --dir "$root/apps/dataset-viewer" generate:data
"$python" -c 'import fontTools, brotli, PIL.Image'
pnpm --dir "$root/apps/dataset-viewer" exec tsc -b
"$python" "$dataset/tools/pack_release.py" --check
mkdir -p "$out/site"
node "$scripts/annotations.ts" "$out"
"$python" "$scripts/previews.py" "$dataset" "$out"
"$python" "$scripts/fonts.py" "$dataset/fonts" "$out"
node "$scripts/site.ts" "$out"
if [[ ${WITH_PAGE_FONTS:-0} == 1 ]]; then
  "$python" "$scripts/../viewer/page_fonts.py" "$out/site" "$out/page-fonts" "$dataset/fonts"
fi
"$python" "$scripts/pack.py" "$out"
