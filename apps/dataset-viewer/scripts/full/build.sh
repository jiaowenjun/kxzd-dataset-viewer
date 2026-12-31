#!/bin/bash
# Build a viewer release from the locked dataset checkout. Write products to a fresh directory.
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)
dataset=${DATASET_DIR:-../kxzd-ocr-dataset}
[[ "$dataset" == /* ]] || dataset="$root/$dataset"
export DATASET_DIR="$dataset"
generated=${DATASET_GENERATED_DIR:-"$root/var/generated"}
[[ "$generated" == /* ]] || generated="$root/$generated"
export DATASET_GENERATED_DIR="$generated"
: "${VIEWER_VERSION:?请指定查看器版本号}"
[[ $VIEWER_VERSION =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]] || { echo "版本号无效" >&2; exit 1; }
out=${1:-var/viewer/$VIEWER_VERSION}
[[ "$out" == /* ]] || out="$root/$out"
scripts="$root/apps/dataset-viewer/scripts/full"
python=${FONT_PYTHON:-${PYTHON:-"$root/var/venvs/dataset-web/bin/python"}}
with_page_fonts=${WITH_PAGE_FONTS:-1}
case "$with_page_fonts" in
  0|1) ;;
  *) echo "WITH_PAGE_FONTS 必须是 0 或 1" >&2; exit 1 ;;
esac
case "${PAGE_FONT_GROUP_SIZE:-2}" in
  1|2|3) ;;
  *) echo "PAGE_FONT_GROUP_SIZE 必须是 1、2 或 3" >&2; exit 1 ;;
esac
if [[ -e "$out" ]]; then
  echo "请指定新的构建目录，已有目录保留：$out" >&2
  exit 1
fi
node "$root/scripts/check-dataset-lock.mjs"
pnpm --dir "$root/apps/dataset-viewer" generate:data
"$python" -c 'import PIL.Image'
pnpm --dir "$root/apps/dataset-viewer" exec tsc -b
mkdir -p "$out/site"
node "$scripts/annotations.ts" "$out"
"$python" "$scripts/previews.py" "$dataset" "$out"
font_files=(kxzd-wyd-large.ttf kxzd-wyd-small.ttf)
if [[ ! -f "$dataset/fonts/kxzd-wyd-large.ttf" && ! -f "$dataset/fonts/kxzd-wyd-small.ttf" ]]; then
  font_files=(guji-large.ttf guji-wuyingdian-plane0.ttf guji-wuyingdian-plane2.ttf guji-wuyingdian-planef.ttf)
fi
has_fonts=1
for file in "${font_files[@]}"; do [[ -f "$dataset/fonts/$file" ]] || has_fonts=0; done
if [[ $has_fonts == 1 ]]; then
  "$python" -c 'import fontTools, brotli'
  "$python" "$scripts/fonts.py" "$dataset/fonts" "$out"
else
  echo "数据仓库没有完整字体资源，完整站点将使用系统字体" >&2
  : > "$out/site/fonts.css"
fi
# 先生成 manifest 和静态资源，分组字体脚本依赖 manifest。
node "$scripts/site.ts" "$out" --build-only
if [[ $with_page_fonts == 1 && $has_fonts == 1 ]]; then
  "$python" "$scripts/../viewer/page_fonts.py" "$out/site" "$out/page-fonts" "$dataset/fonts"
fi
# 最后写入 catalog，使同组页面共享 fontCss。
node "$scripts/site.ts" "$out" --install-only
"$python" "$scripts/pack.py" "$out"
