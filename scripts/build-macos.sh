#!/bin/bash
# Build File Explorer as a universal (Apple silicon + Intel) macOS app.
#
#   scripts/build-macos.sh            build target/macos/File Explorer.app
#   scripts/build-macos.sh --test     run the Rust tests first
#   scripts/build-macos.sh --install  copy the app to /Applications
#   scripts/build-macos.sh --dmg      also make target/macos/FileExplorer-<version>-universal.dmg
#   scripts/build-macos.sh --pkg      also make target/macos/FileExplorer-<version>-universal.pkg,
#                                     an installer that puts the app in /Applications
#   scripts/build-macos.sh --dev      a side-by-side dev build: "File Explorer Dev",
#                                     com.matthewcoto.fileexplorer.dev
#
# Needs rustup with both macOS targets:
#   rustup target add aarch64-apple-darwin x86_64-apple-darwin
# and the icon pack in assets/icons (python3 tools/convert-icons.py).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/target/macos"
TEST=0 INSTALL=0 DMG=0 PKG=0 DEV=0
for arg in "$@"; do
  case "$arg" in
    --test) TEST=1 ;;
    --install) INSTALL=1 ;;
    --dmg) DMG=1 ;;
    --pkg) PKG=1 ;;
    --dev) DEV=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

if [[ $DEV == 1 ]]; then
  APP_NAME="File Explorer Dev"
  BUNDLE_ID="com.matthewcoto.fileexplorer.dev"
else
  APP_NAME="File Explorer"
  BUNDLE_ID="com.matthewcoto.fileexplorer"
fi
APP="$OUT/$APP_NAME.app"
VERSION="$(sed -n 's/^version = "\(.*\)"/\1/p' "$ROOT/Cargo.toml" | head -1)"

step() { printf '\033[36m▸\033[0m %s\n' "$*"; }

# Homebrew's cargo/rustc shadow rustup's and lack the x86_64 standard library.
if command -v rustup >/dev/null; then
  export RUSTC="$(rustup which rustc)" RUSTDOC="$(rustup which rustdoc)"
  CARGO="$(rustup which cargo)"
else
  CARGO=cargo
fi

cd "$ROOT"
if [[ $TEST == 1 ]]; then
  step "Tests"
  "$CARGO" test --workspace --quiet
fi

for target in aarch64-apple-darwin x86_64-apple-darwin; do
  step "Building for $target"
  MACOSX_DEPLOYMENT_TARGET=13.0 "$CARGO" build --release --quiet -p file-explorer --target "$target"
done

step "Assembling $APP_NAME.app ($VERSION)"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
lipo -create \
  "target/aarch64-apple-darwin/release/file-explorer" \
  "target/x86_64-apple-darwin/release/file-explorer" \
  -output "$APP/Contents/MacOS/file-explorer"
strip -x "$APP/Contents/MacOS/file-explorer"

if [[ -d "$ROOT/assets/icons" ]]; then
  ditto "$ROOT/assets/icons" "$APP/Contents/Resources/icons"
else
  echo "  ! no icon pack in assets/icons: run python3 tools/convert-icons.py (see README)"
fi
[[ -f "$ROOT/build/icon.icns" ]] && cp "$ROOT/build/icon.icns" "$APP/Contents/Resources/icon.icns"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>$APP_NAME</string>
  <key>CFBundleDisplayName</key><string>$APP_NAME</string>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleExecutable</key><string>file-explorer</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.utilities</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSHumanReadableCopyright</key><string>Copyright © 2026 Matthew Coto. MIT License.</string>
  <key>NSDesktopFolderUsageDescription</key><string>File Explorer needs access to browse your Desktop.</string>
  <key>NSDocumentsFolderUsageDescription</key><string>File Explorer needs access to browse your Documents.</string>
  <key>NSDownloadsFolderUsageDescription</key><string>File Explorer needs access to browse your Downloads.</string>
  <key>NSRemovableVolumesUsageDescription</key><string>File Explorer needs access to browse removable drives.</string>
  <key>NSAppleEventsUsageDescription</key><string>File Explorer asks Finder which folder a new Finder window shows, so it can open that folder itself.</string>
  <key>NSNetworkVolumesUsageDescription</key><string>File Explorer needs access to browse network shares.</string>
  <!-- Lets LaunchServices make File Explorer the folder handler (see the
       "Use as default file browser" command). -->
  <key>CFBundleDocumentTypes</key>
  <array>
    <dict>
      <key>CFBundleTypeName</key><string>Folder</string>
      <key>CFBundleTypeRole</key><string>Viewer</string>
      <key>LSHandlerRank</key><string>Alternate</string>
      <key>LSItemContentTypes</key>
      <array><string>public.folder</string><string>com.apple.mount-point</string></array>
    </dict>
  </array>
</dict>
</plist>
PLIST

step "Ad-hoc signing"
codesign --force --sign - "$APP"
codesign --verify --strict "$APP"
du -sh "$APP" | sed 's/^/  /'

if [[ $INSTALL == 1 ]]; then
  step "Installing to /Applications"
  # The previous copy goes to the Trash, not away, so it can be put back.
  if [[ -e "/Applications/$APP_NAME.app" ]]; then
    mv "/Applications/$APP_NAME.app" "$HOME/.Trash/$APP_NAME $(date +%Y%m%d-%H%M%S).app"
  fi
  ditto "$APP" "/Applications/$APP_NAME.app"
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "/Applications/$APP_NAME.app" || true
fi

if [[ $DMG == 1 ]]; then
  python3 "$ROOT/scripts/make_dmg.py" "$APP" "$OUT/FileExplorer-$VERSION-universal.dmg" --volume "File Explorer $VERSION"
fi
if [[ $PKG == 1 ]]; then
  python3 "$ROOT/scripts/make_pkg.py" "$APP" "$OUT/FileExplorer-$VERSION-universal.pkg" --version "$VERSION"
fi
printf '\033[32mDone.\033[0m  %s\n' "$APP"
