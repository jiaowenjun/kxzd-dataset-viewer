#!/usr/bin/env bash
# Run on the deployment host after the new release passes its HTTP checks.
# Retain the current release and its verified rollback target.
set -euo pipefail
root=$1; site=$2; current=$3; previous=$4
workers=/opt/kxzd-list-assets/workers
release_dir="$root/releases"
release_pattern='^[0-9]{8}T[0-9]{6}Z-[A-Za-z0-9._-]+$'

exec 9>"$root/.release-switch.lock"
flock -x 9

complete_release() {
  [[ -f "$1/index.html" && -s "$1/index.html" &&
     -f "$1/manifest.json" && -s "$1/manifest.json" &&
     -d "$1/images/original" ]]
}

for path in "$current" "$previous"; do
  [[ $path == "$release_dir/"* && $(dirname "$path") == "$release_dir" ]]
  [[ $(basename "$path") =~ $release_pattern && -d $path && ! -L $path ]]
  complete_release "$path"
done
test "$current" != "$previous"
test -L "$root/$site"
test "$(readlink -f "$root/$site")" = "$current"

# A newer release may belong to a concurrent deployment. Ignore it and hidden
# upload directories. Only delete completed, older release directories.
shopt -s nullglob
for path in "$release_dir"/*; do
  name=$(basename "$path")
  [[ $name =~ $release_pattern && -d $path && ! -L $path ]] || continue
  [[ $path != "$current" && $path != "$previous" && $path < "$current" ]] || continue
  complete_release "$path" || continue
  printf '清理历史发布：%s\n' "$path"
  rm -rf -- "$path"
  # The name is shared with the list asset worker staged for this release.
  if [[ $root == /var/www/guji-ocr ]]; then
    rm -rf -- "$workers/$name"
  fi
done
printf '保留发布：%s\n回滚目标：%s\n' "$current" "$previous"
