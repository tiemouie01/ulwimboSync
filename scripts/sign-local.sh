#!/bin/sh
# Run from the repository root after a release build.
set -eu
app=target/release/bundle/macos/Musync.app
identity=${MUSYNC_SIGN_IDENTITY:-}
if [ -z "$identity" ]; then
  identities=$(security find-identity -v -p codesigning | awk '/"Apple Development:/ {print $2}')
  if [ "$(printf '%s\n' "$identities" | grep -c .)" != 1 ]; then
    echo "Set MUSYNC_SIGN_IDENTITY to one local Apple Development signing identity." >&2
    exit 1
  fi
  identity=$identities
fi
codesign --force --timestamp=none --sign "$identity" --identifier app.musync.desktop.worker "$app/Contents/MacOS/musync-worker"
codesign --force --timestamp=none --sign "$identity" --identifier app.musync.desktop "$app"
codesign --verify --deep --strict --verbose "$app"
