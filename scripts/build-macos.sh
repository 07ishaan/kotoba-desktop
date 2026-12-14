#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

if [[ "$(uname -s)" != "Darwin" ]]; then
  printf 'Build macOS apps on a Mac with Xcode Command Line Tools installed.\n' >&2
  exit 1
fi

for tool in node npm cargo rustup xcrun; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    printf 'Missing macOS build tool: %s\n' "$tool" >&2
    exit 1
  fi
done

if ! xcode-select -p >/dev/null 2>&1; then
  printf 'Install Xcode Command Line Tools with: xcode-select --install\n' >&2
  exit 1
fi

rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm ci
npm run tauri build -- --config src-tauri/tauri.macos.conf.json --target universal-apple-darwin --bundles dmg

printf '\nUniversal Intel + Apple Silicon DMG is in:\n'
printf '%s\n' "$repo_root/src-tauri/target/universal-apple-darwin/release/bundle/dmg"
if [[ -z "${APPLE_SIGNING_IDENTITY:-}" && -z "${APPLE_CERTIFICATE:-}" ]]; then
  printf '\nThis build is ad-hoc signed for testing. For public downloads, sign and notarize it with an Apple Developer ID.\n'
fi

