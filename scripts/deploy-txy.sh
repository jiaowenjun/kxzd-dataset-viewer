#!/usr/bin/env bash
# Build and deploy the Web viewer to txy. Retain the current and rollback releases.
set -Eeuo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
work_mount=${KXZD_WORK_MOUNT:-/Volumes/WD-2T}
work_root=${KXZD_WORK:-$work_mount/kxzd-workdir/kxzd-dataset-viewer}
checkouts_dir=${DATASET_CHECKOUTS_DIR:-$work_mount/kxzd-workdir/checkouts}
remote=${DEPLOY_REMOTE:-txy}
remote_root=${DEPLOY_REMOTE_ROOT:-/var/www/guji-ocr}
site_name=${DEPLOY_SITE_NAME:-kxzd-dataset}
base_url=${DEPLOY_BASE_URL:-https://weimo.ink/kxzd-dataset}
dataset_dir=${DATASET_DIR:-}
generated_override=${DATASET_GENERATED_DIR:-}
generated_dir=$generated_override
font_python=${FONT_PYTHON:-"$work_root/var/venvs/dataset-web/bin/python"}
viewer_version=${VIEWER_VERSION:-}
mode=fast
out=${DEPLOY_OUT:-}

usage() {
  cat <<'EOF'
用法：scripts/deploy-txy.sh [--fast | --full] [选项]

默认执行前端快速部署，只更新查看器静态资源，沿用线上已锁定的数据、原图和逐页字体。
完整发布用 --full，会从 dataset.lock.json 指定的数据 checkout 重建站点和字体包。

选项：
  --fast              前端快速部署（默认）
  --full              构建并部署完整站点
  --version VERSION   发布版本；快速模式用于只更新查看器版本，例如 0.1.4（也可用 VIEWER_VERSION）
  --data-dir PATH     锁定数据 checkout（也可用 DATASET_DIR）
  --out PATH          完整发布输出目录（也可用 DEPLOY_OUT）
  --remote HOST       SSH 主机别名（默认 txy）
  -h, --help          显示帮助

环境变量可覆盖 KXZD_WORK、DATASET_GENERATED_DIR、FONT_PYTHON、
KXZD_WORK_MOUNT、DATASET_CHECKOUTS_DIR、DEPLOY_REMOTE_ROOT、DEPLOY_SITE_NAME 和
DEPLOY_BASE_URL。
EOF
}

while (($#)); do
  case "$1" in
    --fast) mode=fast; shift ;;
    --full) mode=full; shift ;;
    --version)
      (($# >= 2)) || { echo "--version 缺少参数" >&2; exit 2; }
      viewer_version=$2; shift 2 ;;
    --data-dir)
      (($# >= 2)) || { echo "--data-dir 缺少参数" >&2; exit 2; }
      dataset_dir=$2; shift 2 ;;
    --out)
      (($# >= 2)) || { echo "--out 缺少参数" >&2; exit 2; }
      out=$2; shift 2 ;;
    --remote)
      (($# >= 2)) || { echo "--remote 缺少参数" >&2; exit 2; }
      remote=$2; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知选项：$1" >&2; usage >&2; exit 2 ;;
  esac
done

[[ $remote_root =~ ^/[A-Za-z0-9._/-]+$ ]] || { echo "DEPLOY_REMOTE_ROOT 必须是简单的绝对路径" >&2; exit 2; }
[[ $site_name =~ ^[A-Za-z0-9._-]+$ ]] || { echo "DEPLOY_SITE_NAME 无效" >&2; exit 2; }
if [[ $mode == full && -z $viewer_version ]]; then
  echo "完整发布需通过 --version 或 VIEWER_VERSION 指定版本" >&2; exit 2
fi
if [[ -n $viewer_version ]]; then
  [[ $viewer_version =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][A-Za-z0-9.-]+)?$ ]] || {
    echo "版本号无效：$viewer_version" >&2; exit 2;
  }
fi

lock_commit=$(node -e 'const fs=require("node:fs");process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1],"utf8")).dataset.sourceCommit)' "$root/dataset.lock.json")
expected_data=$(node -e 'const {dataset} = require(process.argv[1]); process.stdout.write(dataset.releaseVersion ?? dataset.sourceCommit.slice(0, 12))' "$root/dataset.lock.json")
scan_id=${lock_commit:0:8}
first_reading_page=$(node -p 'require(process.argv[1]).FIRST_READING_PAGE' "$root/apps/dataset-viewer/src/catalog.ts")
generated_dir=${generated_dir:-"$work_root/var/generated/$scan_id/from-$first_reading_page"}
if [[ -z $dataset_dir ]]; then
  locked_dir="$checkouts_dir/kxzd-ocr-dataset-$scan_id"
  dataset_dir=$([[ -d $locked_dir/.git || -f $locked_dir/.git ]] && printf '%s' "$locked_dir" || printf '%s' "$root/../kxzd-ocr-dataset")
fi
[[ $dataset_dir = /* ]] || dataset_dir=$(cd "$root" && cd "$dataset_dir" && pwd -P)
[[ -d $dataset_dir ]] || { echo "数据 checkout 不存在：$dataset_dir" >&2; exit 2; }
dataset_dir=$(cd "$dataset_dir" && pwd -P)
[[ $dataset_dir == /Volumes/* ]] || { echo "数据 checkout 必须位于外置卷：$dataset_dir" >&2; exit 2; }
actual_commit=$(git -C "$dataset_dir" rev-parse HEAD 2>/dev/null) || {
  echo "无法读取数据 checkout 的 Git 提交：$dataset_dir" >&2; exit 2;
}
[[ $actual_commit == "$lock_commit" ]] || {
  echo "数据 checkout 提交与 dataset.lock.json 不符：$actual_commit != $lock_commit" >&2; exit 2;
}

# All generated data, temporary files and release outputs belong on the work volume.
[[ $work_mount == /Volumes/* && -d $work_mount ]] || {
  echo "KXZD_WORK_MOUNT 外置工作卷未挂载：$work_mount" >&2; exit 2;
}
mounted_at=$(df -P "$work_mount" | awk 'END { print $NF }')
[[ $mounted_at == "$work_mount" ]] || {
  echo "KXZD_WORK_MOUNT 不是独立挂载卷：$work_mount" >&2; exit 2;
}
case "$work_root" in "$work_mount"|"$work_mount"/*) ;; *)
  echo "KXZD_WORK 必须位于 KXZD_WORK_MOUNT 内" >&2; exit 2 ;;
esac
case "$generated_dir" in "$work_mount"/*) ;; *)
  echo "DATASET_GENERATED_DIR 必须位于 KXZD_WORK_MOUNT 内" >&2; exit 2 ;;
esac
df -h "$work_mount"
mkdir -p "$work_root/var/generated" "$work_root/tmp/viewer-deploy" "$work_root/var/releases"
tmpdir=$(mktemp -d "$work_root/tmp/viewer-deploy/run.XXXXXXXX")
trap 'rm -rf -- "$tmpdir"' EXIT
export TMPDIR="$tmpdir" TMP="$tmpdir" TEMP="$tmpdir"
export DATASET_DIR="$dataset_dir" DATASET_GENERATED_DIR="$generated_dir" FONT_PYTHON="$font_python"
source_commit=$(git -C "$root" rev-parse --short=12 HEAD)
release_name="$(date -u +%Y%m%dT%H%M%SZ)-v${viewer_version:-frontend}-${source_commit:0:7}"
if [[ $mode == full ]]; then
  out=${out:-"$work_root/var/releases/$release_name"}
  [[ $out = /* ]] || out="$root/$out"
  [[ ! -e $out ]] || { echo "发布目录已存在：$out" >&2; exit 1; }
  [[ $out == "$work_mount"/* ]] || { echo "DEPLOY_OUT 必须位于 KXZD_WORK_MOUNT 内" >&2; exit 2; }
fi

manifest="$tmpdir/manifest.json"
if [[ $mode == fast ]]; then
  echo "读取线上清单：$base_url/manifest.json"
  curl --compressed --fail --silent --show-error --location --retry 3 --retry-all-errors --max-time 60 \
    "$base_url/manifest.json?deploy=$(date +%s)" -o "$manifest"
  node - "$manifest" "$expected_data" "$viewer_version" <<'NODE'
const fs = require('node:fs')
const [file, expected, version] = process.argv.slice(2)
const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
if (manifest.datasetVersion !== expected) throw new Error(`线上数据 ${manifest.datasetVersion} 与锁定数据 ${expected} 不符`)
if (!manifest.pages?.length) throw new Error('线上清单没有页面')
console.log(`线上清单校验：查看器 ${manifest.version}，数据 ${manifest.datasetVersion}，${manifest.pages.length} 页`)
if (version) {
  manifest.version = version
  fs.writeFileSync(file, JSON.stringify(manifest) + '\n')
  console.log(`快速发布使用查看器版本：${version}`)
}
NODE
  viewer_build="$tmpdir/viewer"
  export VIEWER_BUILD_DIR="$viewer_build"
  if [[ -n $generated_override || ! -s $generated_dir/search-data.json || ! -s $generated_dir/toc-data.json ]]; then
    pnpm --dir "$root/apps/dataset-viewer" generate:data --force
  else
    echo "复用锁定数据生成缓存：$generated_dir"
  fi
  pnpm --dir "$root/apps/dataset-viewer" exec tsc --noEmit --pretty false --tsBuildInfoFile "$tmpdir/viewer.tsbuildinfo"
  node "$root/apps/dataset-viewer/scripts/viewer/build.ts"
  stage="$tmpdir/stage/site"
  mkdir -p "$stage"
  cp "$manifest" "$stage/manifest.json"
  node --input-type=module - "$root/apps/dataset-viewer/scripts/viewer/prepare.ts" "$viewer_build" "$stage" "$first_reading_page" <<'NODE'
import { pathToFileURL } from 'node:url'
const [prepareFile, viewer, site, firstPage] = process.argv.slice(2)
const { installViewer, readIndex } = await import(pathToFileURL(prepareFile).href)
// 快速部署保留线上数据清单，只为已开放的页生成阅读器目录和分桶。
const index = readIndex(site + '/manifest.json')
index.pages = index.pages.filter(entry => entry.page >= Number(firstPage))
if (!index.pages.length) throw new Error('线上清单缺少可阅读的页面')
installViewer(viewer, site, { originals: './', fonts: './' }, index)
NODE
  rg -l --fixed-strings 'book-title-fill' "$stage/assets" >/dev/null || {
    echo "构建资源中缺少书名底色修复" >&2; exit 1;
  }
else
  [[ -x $font_python ]] || { echo "字体 Python 环境不可用：$font_python" >&2; exit 2; }
  make -C "$root" check-dataset
  echo "构建完整发布：$out"
  VIEWER_VERSION="$viewer_version" bash "$root/apps/dataset-viewer/scripts/full/build.sh" "$out"
  stage="$out/site"
  manifest="$stage/manifest.json"
  node - "$manifest" "$viewer_version" "$expected_data" <<'NODE'
const fs = require('node:fs')
const [file, version, expectedData] = process.argv.slice(2)
const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
if (manifest.version !== version || manifest.datasetVersion !== expectedData)
  throw new Error(`发布清单版本不符：${manifest.version} / ${manifest.datasetVersion}`)
console.log(`完整发布校验：${manifest.pages.length} 页，版本 ${version}`)
NODE
fi

[[ -f $stage/index.html && -f $stage/manifest.json && -d $stage/assets && -d $stage/catalog ]] || {
  echo "发布站点缺少必需文件：$stage" >&2; exit 1;
}
if [[ $mode == full ]]; then
  [[ -d $out/page-fonts ]] || { echo "完整发布缺少逐页字体目录" >&2; exit 1; }
fi

# Web-only list assets are derived from the deployed scans and WOFF2, not the reader font package.
node "$root/apps/dataset-viewer/scripts/viewer/build-list-worker.ts" "$tmpdir/list-worker"
node --input-type=module - "$stage/index.html" <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs'
const file = process.argv[2]
const html = readFileSync(file, 'utf8')
if (!html.includes('</head>')) throw new Error('缺少查看器 head')
writeFileSync(file, html.replace('</head>', '<meta name="kxzd-list-assets" content="1"></head>'))
NODE

# Save the previous release for an atomic rollback if an HTTP smoke check fails.
previous_file="$tmpdir/previous-release.txt"
ssh "$remote" bash -s -- "$remote_root" "$site_name" <<'REMOTE' > "$previous_file"
set -eu
root=$1
site=$2
path="$root/$site"
test -L "$path"
real=$(readlink -f "$path")
case "$real" in
  "$root"/releases/*) ;;
  *) echo "入口没有指向 releases/ 中的目录" >&2; exit 1 ;;
esac
printf '%s' "$real"
REMOTE
previous=$(cat "$previous_file")
[[ -n $previous ]] || { echo "无法读取当前发布入口" >&2; exit 1; }
old_manifest="$tmpdir/old-manifest.json"
curl --compressed --fail --silent --show-error --location --max-time 30 "$base_url/manifest.json?deploy=$(date +%s)" -o "$old_manifest"
# Fast deployment must reuse the same data. Full deployment may replace the
# snapshot, but reuse the previous scans only when every page identity matches.
scan_target=
if [[ $mode == fast ]]; then
  node - "$old_manifest" "$expected_data" <<'NODE'
const fs = require('node:fs')
const [file, expected] = process.argv.slice(2)
const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
if (manifest.datasetVersion !== expected) throw new Error('切换前线上数据版本发生变化')
NODE
else
  scan_checks="$tmpdir/scan-sha256s"
  reuse_file="$tmpdir/reuse-previous-scans.txt"
  node "$root/scripts/deploy-scan-manifest.mjs" "$old_manifest" "$manifest" "$scan_checks" > "$reuse_file"
  reuse_previous_scans=$(cat "$reuse_file")
  scan_target_file="$tmpdir/scan-target.txt"
  ssh "$remote" bash -s -- "$remote_root" "$scan_id" "$previous" "$reuse_previous_scans" <<'REMOTE' > "$scan_target_file"
set -eu
root=$1; scan_id=$2; previous=$3; reusable=$4
if [[ -d "$root/scans/$scan_id" ]]; then
  target=$(readlink -f "$root/scans/$scan_id")
elif [[ $reusable == 1 && -d "$previous/images/original" ]]; then
  target=$(readlink -f "$previous/images/original")
else
  echo "缺少与新清单匹配的原图目录：$root/scans/$scan_id" >&2
  exit 1
fi
case "$target" in "$root"/scans/*) ;; *) exit 1 ;; esac
test -d "$target"
printf '%s' "$target"
REMOTE
  scan_target=$(cat "$scan_target_file")
  [[ $scan_target =~ ^/[A-Za-z0-9._/-]+$ ]] || { echo "原图目录无效" >&2; exit 1; }
  echo "校验原图目录：$scan_target"
  ssh "$remote" "cd '$scan_target' && sha256sum --quiet -c -" < "$scan_checks"
fi

remote_release="$remote_root/releases/$release_name"
remote_tmp="$remote_root/releases/.${release_name}.upload.$$"
[[ $remote_release =~ ^/[A-Za-z0-9._/-]+$ ]] || { echo "发布路径无效" >&2; exit 2; }
switched=0
rollback() {
  code=$?
  if (( switched )); then
    echo "线上检查失败，恢复上一版：$previous" >&2
    ssh "$remote" bash -s -- "$remote_root" "$site_name" "$previous" "$remote_release" <<'REMOTE' || true
set -eu
root=$1; site=$2; target=$3; release=$4
path="$root/$site"
exec 9>"$root/.release-switch.lock"
flock -x 9
current=$(readlink -f "$path" 2>/dev/null || true)
if [[ "$current" == "$release" ]]; then
  next="$root/.${site}.rollback.$$"
  ln -s "$target" "$next"
  mv -Tf "$next" "$path"
elif [[ "$current" != "$target" ]]; then
  echo "入口已由其他发布切换，保留当前指向：$current" >&2
fi
REMOTE
  fi
  ssh "$remote" "rm -rf -- '$remote_tmp'" >/dev/null 2>&1 || true
  rm -rf -- "$tmpdir"
  exit "$code"
}
trap rollback EXIT INT TERM

ssh "$remote" bash -s -- "$remote_root" "$site_name" "$previous" "$remote_release" "$remote_tmp" <<'REMOTE'
set -eu
root=$1; site=$2; previous=$3; release=$4; tmp=$5
current=$(readlink -f "$root/$site")
test "$current" = "$previous"
test ! -e "$release"
test ! -L "$release"
if [[ -d "$previous" ]]; then
  mkdir -p "$root/releases"
fi
REMOTE

if [[ $mode == fast ]]; then
  ssh "$remote" bash -s -- "$previous" "$remote_tmp" "$viewer_version" <<'REMOTE'
set -eu
previous=$1; tmp=$2; version=${3:-}
cp -al -- "$previous" "$tmp"
# Detach the replaced files so changing permissions cannot affect the live release.
rm -rf -- "$tmp/assets" "$tmp/catalog"
rm -f -- "$tmp/index.html"
if [[ -n "$version" ]]; then
  rm -f -- "$tmp/manifest.json"
fi
REMOTE
  rsync -a "$stage/assets/" "$remote:$remote_tmp/assets/"
  rsync -a "$stage/catalog/" "$remote:$remote_tmp/catalog/"
  rsync -a "$stage/index.html" "$remote:$remote_tmp/index.html"
  if [[ -n $viewer_version ]]; then
    rsync -a "$stage/manifest.json" "$remote:$remote_tmp/manifest.json"
  fi
  ssh "$remote" bash -s -- "$remote_tmp" "$previous" "$viewer_version" <<'REMOTE'
set -eu
tmp=$1; previous=$2; version=${3:-}
# The local work volume may supply owner-only modes for static resources.
find "$tmp/assets" "$tmp/catalog" -type d -exec chmod 755 {} +
find "$tmp/assets" "$tmp/catalog" -type f -exec chmod 644 {} +
# Already-open pages may request a lazy chunk after the release switches.
# Link old assets only after chmod so the live files are never modified.
cp -aln -- "$previous/assets/." "$tmp/assets/"
chmod 644 "$tmp/index.html"
if [[ -n "$version" ]]; then
  chmod 644 "$tmp/manifest.json"
fi
REMOTE
else
  ssh "$remote" "mkdir -p '$remote_tmp'"
  # The previous release lives on the same filesystem. Reuse identical files
  # by content without changing timestamps or modes on its hard links.
  rsync -r --checksum --link-dest="$previous" "$stage/" "$remote:$remote_tmp/"
  rsync -r --checksum --link-dest="$previous/page-fonts" "$out/page-fonts/" "$remote:$remote_tmp/page-fonts/"
  ssh "$remote" bash -s -- "$previous" "$remote_tmp" <<'REMOTE'
set -eu
previous=$1; tmp=$2
# Retain old immutable JS and font URLs referenced by cached pages and CSS.
for dir in assets fonts page-fonts; do
  if [[ -d "$previous/$dir" ]]; then
    mkdir -p "$tmp/$dir"
    cp -aln -- "$previous/$dir/." "$tmp/$dir/"
  fi
done
REMOTE
fi

bash "$root/scripts/stage-list-assets.sh" "$remote" "$remote_tmp" "$release_name" "$tmpdir/list-worker" "$scan_target"

switched=1
# SSH joins arguments into a command string. An empty fast-mode scan target
# disappears on the remote shell, so keep it after all required arguments.
ssh "$remote" bash -s -- "$remote_root" "$remote_tmp" "$remote_release" "$remote_root/$site_name" "$previous" "$scan_target" <<'REMOTE'
set -eu
root=$1; tmp=$2; release=$3; site=$4; previous=$5; scan_target=${6:-}
if [[ ! -e "$tmp/images/original" && ! -L "$tmp/images/original" ]]; then
  test -d "$scan_target"
  ln -s "$scan_target" "$tmp/images/original"
fi
test -d "$tmp/images/original"
test -f "$tmp/index.html"
test -f "$tmp/manifest.json"
test -f "$tmp/annotations/kwyd-07431.json.gz"
test -d "$tmp/page-fonts"
test -d "$tmp/assets"
# The previous symlink is rechecked immediately before the atomic replacement.
exec 9>"$root/.release-switch.lock"
flock -x 9
test "$(readlink -f "$site")" = "$previous"
mv "$tmp" "$release"
next="$root/.${site##*/}.next.$$"
ln -s "$release" "$next"
mv -Tf "$next" "$site"
REMOTE

expected_version=$(node -e "const m=require('$manifest');process.stdout.write(m.version)")
check_manifest="$tmpdir/live-manifest.json"
curl --compressed --fail --silent --show-error --location --retry 3 --retry-all-errors --max-time 60 \
  "$base_url/manifest.json?deploy=$(date +%s)" -o "$check_manifest"
node - "$check_manifest" "$expected_version" "$expected_data" <<'NODE'
const fs = require('node:fs')
const [file, version, expectedData] = process.argv.slice(2)
const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
if (manifest.version !== version || manifest.datasetVersion !== expectedData)
  throw new Error(`线上版本不符：${manifest.version} / ${manifest.datasetVersion}`)
console.log(`线上清单通过：${manifest.version}，数据 ${manifest.datasetVersion}`)
NODE
curl --fail --silent --show-error --head --max-time 30 "$base_url/annotations/kwyd-07431.json.gz" >/dev/null
curl --fail --silent --show-error --head --max-time 30 "$base_url/images/074/kwyd-07431.webp" >/dev/null
for view in corrections pua; do
  curl --fail --silent --show-error --max-time 30 "$base_url/list-assets/$view.css" -o "$tmpdir/$view.css"
  test -s "$tmpdir/$view.css"
done
rg --fixed-strings 'GujiListSmall' "$tmpdir/pua.css" >/dev/null
bundle=$(find "$stage/assets" -maxdepth 1 -type f -name 'index-*.js' -print -quit)
[[ -n $bundle ]] || { echo "构建目录中缺少查看器 JS bundle" >&2; exit 1; }
bundle_name=$(basename "$bundle")
curl --compressed --fail --silent --show-error --location --max-time 30 "$base_url/assets/$bundle_name" |
  rg --fixed-strings 'book-title-fill' >/dev/null || { echo "线上查看器 JS 未包含书名底色修复" >&2; exit 1; }
switched=0
trap - EXIT INT TERM
ssh "$remote" "rm -rf -- '$remote_tmp'" >/dev/null 2>&1 || true
rm -rf -- "$tmpdir"
# Pruning happens only after the smoke checks, with automatic rollback disabled.
# A pruning error must not undo an otherwise successful deployment.
if ! ssh "$remote" bash -s -- "$remote_root" "$site_name" "$remote_release" "$previous" < "$root/scripts/prune-txy-releases.sh"; then
  echo "部署已通过检查，但历史版本清理失败；请核对当前入口和回滚目标" >&2
  echo "当前发布：$remote_release" >&2
  echo "回滚目标：$previous" >&2
  exit 1
fi
echo "部署完成：$base_url/?page=7431"
echo "当前发布：$remote_release"
echo "回滚目标：$previous"
