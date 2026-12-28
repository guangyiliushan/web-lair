#!/usr/bin/env bash
# Build one deterministic .tar.gz: <top-dir>/<binary-name> plus extras.
# Usage: make-tarball.sh <out.tar.gz> <top-dir> <binary> <binary-name> [src=dst ...]
set -euo pipefail
out=$1 top=$2 bin=$3 bin_name=$4
shift 4

stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
mkdir -p "$stage/$top"
cp "$bin" "$stage/$top/$bin_name"
chmod 0755 "$stage/$top/$bin_name"

for spec in "$@"; do
  src=${spec%%=*}
  dst=${spec#*=}
  mkdir -p "$(dirname "$stage/$top/$dst")"
  cp -R "$src" "$stage/$top/$dst"
done

# SOURCE_DATE_EPOCH (set by the workflow) makes the archive byte-reproducible.
tar -C "$stage" --sort=name --mtime="@${SOURCE_DATE_EPOCH:-0}" --owner=0 --group=0 --numeric-owner -cf - "$top" | gzip -n > "$out"
