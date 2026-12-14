#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
bundle_targets="${1:-rpm}"
cd "$repo_root"

for tool in node npm cargo pkg-config; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    printf 'Missing build tool: %s\n' "$tool" >&2
    exit 1
  fi
done

if ! pkg-config --exists webkit2gtk-4.1 gtk+-3.0; then
  printf 'Missing Tauri Linux development libraries. See docs/LINUX_BAZZITE_SETUP.md.\n' >&2
  exit 1
fi

npm ci
npm run tauri build -- --config src-tauri/tauri.linux.conf.json --bundles "$bundle_targets"
printf '\nLinux bundles are in: %s\n' "$repo_root/src-tauri/target/release/bundle"

