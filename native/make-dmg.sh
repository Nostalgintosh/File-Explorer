#!/bin/bash
# Package the native app bundle built by build-macos.sh into a drag-to-install DMG.
#
# Same look as the Electron release: build/background.png (+ @2x) behind the app
# icon and an Applications link, 540x380 window, 96 px icons, the app icon as the
# volume icon, compressed as ULFO (macOS 10.11+).
#
# The window layout (.DS_Store) is written with the dmgbuild copy that
# electron-builder vendors in node_modules/dmg-builder; without it (no
# `npm install` in the repo root) the DMG still works, just without the layout.
#
# Output: native/out/FileExplorer-Native-<version>-universal.dmg
# Usage:  native/make-dmg.sh            (run native/build-macos.sh first)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
OUT="$HERE/out"
APP_NAME="File Explorer (Native Preview)"
APP="$OUT/$APP_NAME.app"
VERSION="$(sed -n 's/.*<Version>\(.*\)<\/Version>.*/\1/p' "$HERE/app/FileExplorer.csproj")"
DMG="$OUT/FileExplorer-Native-$VERSION-universal.dmg"
VOLNAME="File Explorer $VERSION"
VENDOR="$ROOT/node_modules/dmg-builder/vendor"

step() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

[[ -d "$APP" ]] || { echo "no app bundle at $APP: run native/build-macos.sh first" >&2; exit 1; }
codesign --verify --deep --strict "$APP"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/fe-dmg.XXXXXX")"
MOUNT=""
cleanup() {
  [[ -n "$MOUNT" ]] && hdiutil detach "$MOUNT" -quiet -force 2>/dev/null || true
  rm -rf "$WORK"
}
trap cleanup EXIT

step "Creating a writable image"
# Room for the app plus slack for HFS+ overhead and the background.
size_mb=$(( $(du -sm "$APP" | cut -f1) + 40 ))
hdiutil create -quiet -size "${size_mb}m" -fs HFS+ -volname "$VOLNAME" -ov "$WORK/rw.dmg"
# Mount under /Volumes (not a temp folder): Finder resolves the background
# image's alias against the volume, so it has to be where Finder expects it.
[[ -e "/Volumes/$VOLNAME" ]] && { echo "/Volumes/$VOLNAME is already mounted: eject it first" >&2; exit 1; }
MOUNT="/Volumes/$VOLNAME"
hdiutil attach -quiet -nobrowse -noautoopen "$WORK/rw.dmg"

step "Copying the app"
ditto "$APP" "$MOUNT/$APP_NAME.app"
ln -s /Applications "$MOUNT/Applications"
SETFILE="$(xcrun -f SetFile 2>/dev/null || true)"

if [[ -f "$ROOT/build/icon.icns" ]]; then
  cp "$ROOT/build/icon.icns" "$MOUNT/.VolumeIcon.icns"
  if [[ -n "$SETFILE" ]]; then
    "$SETFILE" -c icnC "$MOUNT/.VolumeIcon.icns"
    "$SETFILE" -a C "$MOUNT"
  fi
fi

if [[ -f "$VENDOR/dmgbuild/core.py" && -f "$ROOT/build/background.png" ]]; then
  step "Laying out the window"
  mkdir "$MOUNT/.background"
  bg="$MOUNT/.background/background.tiff"
  if [[ -f "$ROOT/build/background@2x.png" ]]; then
    tiffutil -cathidpicheck "$ROOT/build/background.png" "$ROOT/build/background@2x.png" -out "$bg" >/dev/null 2>&1
  else
    sips -s format tiff "$ROOT/build/background.png" --out "$bg" >/dev/null 2>&1
  fi
  chflags hidden "$MOUNT/.background"
  # The vendored script reads its settings from the environment; it imports its
  # sibling packages, so it runs from the vendor folder.
  (cd "$VENDOR" && env \
    volumePath="$MOUNT" \
    backgroundFile="$bg" \
    iconSize=96 iconTextSize=12 \
    windowX=400 windowY=$(( (1440 - 380) / 2 )) windowWidth=540 windowHeight=380 \
    iconLocations="'$APP_NAME.app': (135, 180), 'Applications': (405, 180)" \
    PYTHONIOENCODING=utf8 \
    python3 -W ignore dmgbuild/core.py)
else
  echo "  ! no window layout: run 'npm install' in the repo root for node_modules/dmg-builder"
fi

step "Compressing"
sync
hdiutil detach -quiet "$MOUNT"
MOUNT=""
rm -f "$DMG"
hdiutil convert -quiet "$WORK/rw.dmg" -format ULFO -o "$DMG"
hdiutil verify -quiet "$DMG"

ls -lh "$DMG" | awk '{print "  " $5}'
printf '\033[32mDone.\033[0m  %s\n' "$DMG"
