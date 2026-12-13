#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
manifest="$repo_root/flatpak/com.ishaan.voicelanguagetutor.yml"
app_id="com.ishaan.voicelanguagetutor"
build_dir="${KOTOBA_FLATPAK_BUILD_DIR:-$repo_root/.flatpak-build}"
repo_dir="${KOTOBA_FLATPAK_REPO_DIR:-$repo_root/.flatpak-repo}"

if command -v flatpak-builder >/dev/null 2>&1; then
  builder=(flatpak-builder)
elif command -v flatpak >/dev/null 2>&1 && flatpak info org.flatpak.Builder >/dev/null 2>&1; then
  builder=(flatpak run org.flatpak.Builder)
else
  printf 'Install flatpak-builder (or the org.flatpak.Builder Flatpak). See docs/LINUX_BAZZITE_SETUP.md.\n' >&2
  exit 1
fi

if ! flatpak remote-list --columns=name | grep -qx flathub; then
  printf 'Add the Flathub remote before building: flatpak remote-add --user --if-not-exists flathub https://flathub.org/repo/flathub.flatpakrepo\n' >&2
  exit 1
fi

"${builder[@]}" --user --force-clean --install --install-deps-from=flathub \
  --share=network --repo="$repo_dir" "$build_dir" "$manifest"

printf '\nKotoba Flatpak built and installed for this user. Launch with:\n'
printf 'flatpak run %s\n' "$app_id"
