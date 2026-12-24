#!/bin/sh
# Checks the signature of each app electron-builder left in a folder, and with `notarized` Apple's ticket on it.
#   sh desktop/scripts/verify-macos.sh desktop/out [notarized]
set -eu
found=
for app in "$1"/mac*/*.app; do
  [ -d "$app" ] || continue
  found=1
  codesign --verify --deep --strict --verbose=2 "$app"
  if [ "${2:-}" = notarized ]; then
    xcrun stapler validate "$app"
    spctl --assess --type execute --verbose=2 "$app"
  fi
  echo "ok: $app"
done
[ -n "$found" ] || { echo "no app in $1" >&2; exit 1; }
