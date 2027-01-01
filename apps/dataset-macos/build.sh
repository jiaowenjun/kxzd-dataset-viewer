#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

# 本工作区要求 DerivedData、模块缓存及全部临时目录落在已挂载的外置工作卷。
volume=/Volumes/GujiOCR-Work
work="$volume/kxzd-dataset-viewer"
for directory in "$volume" "$work/var" "$work/tmp"; do
    if [[ ! -d "$directory" || "$(df -h "$directory" | awk 'END {print $NF}')" != "$volume" ]]; then
        echo "外置工作目录不可用，已停止构建 $directory" >&2
        exit 1
    fi
done
df -h "$work/var" "$work/tmp"
export TMPDIR="$work/tmp" TMP="$work/tmp" TEMP="$work/tmp"
scratch="$(mktemp -d "$work/tmp/macos.XXXXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT
export TMPDIR="$scratch" TMP="$scratch" TEMP="$scratch"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
derived="$work/var/macos-derived"
export CLANG_MODULE_CACHE_PATH="$derived/ModuleCache.noindex"
export SWIFT_MODULECACHE_PATH="$CLANG_MODULE_CACHE_PATH"
export XDG_CACHE_HOME="$scratch/cache"

configuration=Debug
action=build
case "${1:-build}" in
    build) ;;
    release) configuration=Release ;;
    test) action=test ;;
    engine-test) Engine/build.sh "$derived/Transfer" test; exit 0 ;;
    *) echo "用法 $0 [build|release|test|engine-test]" >&2; exit 2 ;;
esac

xcodebuild -project KangxiReader.xcodeproj -scheme KangxiReader \
    -configuration "$configuration" -destination "platform=macOS,arch=$(uname -m)" \
    -derivedDataPath "$derived" "KXZD_ONLINE_INDEX_DIR=${KXZD_ONLINE_INDEX_DIR:-}" "$action"
if [[ "$action" == build ]]; then
    echo "$derived/Build/Products/$configuration/KangxiReader.app"
fi
