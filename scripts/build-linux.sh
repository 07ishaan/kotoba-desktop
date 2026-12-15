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
bundle_dir="$repo_root/src-tauri/target/release/bundle"

# Tauri derives RPM filenames from the human-readable productName, which contains
# spaces. Rename only the generated RPM artifact to a shell-friendly Kotoba filename.
if [[ ",$bundle_targets," == *",rpm,"* ]]; then
  shopt -s nullglob
  for rpm_file in "$bundle_dir/rpm/Voice Language Tutor-"*.rpm; do
    rpm_name="${rpm_file##*/Voice Language Tutor-}"
    mv -- "$rpm_file" "$bundle_dir/rpm/kotoba-$rpm_name"
  done
fi

printf '\nLinux bundles are in: %s\n' "$bundle_dir"
