#!/bin/bash
set -euo pipefail
# 仅在显式指定目录时附带 Viewer 已生成的同版索引。源码仓库不存放转写副本。
export TMPDIR="$TARGET_TEMP_DIR" TMP="$TARGET_TEMP_DIR" TEMP="$TARGET_TEMP_DIR"
file="$TARGET_TEMP_DIR/online-index.json"
if [[ -n "${KXZD_ONLINE_INDEX_DIR:-}" ]]; then
    {
        printf '{"search":'
        cat "$KXZD_ONLINE_INDEX_DIR/search-data.json"
        printf ',"contents":'
        cat "$KXZD_ONLINE_INDEX_DIR/toc-data.json"
        printf '}'
    } > "$file"
else
    printf '{}' > "$file"
fi
if ! cmp -s "$file" "$SCRIPT_OUTPUT_FILE_0"; then
    install -m 644 "$file" "$SCRIPT_OUTPUT_FILE_0"
fi
