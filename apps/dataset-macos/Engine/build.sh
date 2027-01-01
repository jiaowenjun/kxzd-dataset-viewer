#!/bin/bash
set -euo pipefail
# 在 DerivedData 组装共享 Rust 源码，保持 Windows 工作区无需创建符号链接。
here="$(cd "$(dirname "$0")" && pwd)"
common="$here/../../dataset-desktop/src"
stage="${1:?expected build directory}"
mkdir -p "$stage/src"
for item in Cargo.toml Cargo.lock; do
    cmp -s "$here/$item" "$stage/$item" || cp "$here/$item" "$stage/$item"
done
cmp -s "$here/main.rs" "$stage/src/main.rs" || cp "$here/main.rs" "$stage/src/"
for item in download.rs site.rs modelscope.json download; do
    if [[ "$(readlink "$stage/src/$item" || true)" != "$common/$item" ]]; then
        ln -sfn "$common/$item" "$stage/src/$item"
    fi
done
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"
export CARGO_TARGET_DIR="$stage/target"
export MACOSX_DEPLOYMENT_TARGET=13.3
cd "$stage"
if [[ "${2:-}" == test ]]; then
    exec cargo test --locked
fi
cargo build --release --locked
if [[ -n "${2:-}" ]]; then
    mkdir -p "$2"
    install -m 755 "$stage/target/release/kangxi-transfer" "$2/kangxi-transfer"
    codesign --force --sign "${EXPANDED_CODE_SIGN_IDENTITY:--}" "$2/kangxi-transfer"
fi
