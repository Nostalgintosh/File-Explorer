#!/usr/bin/env bash
# Build the native File Explorer and assemble one macOS app bundle:
#
#   Rust core (native/core)          -> libfe_core.dylib       (C ABI)
#   C/C++ platform (native/platform) -> libfe_platform.dylib   (C ABI, Objective-C++)
#   C# Avalonia UI (native/app)      -> FileExplorer + .NET runtime, self-contained
#
# Output: native/out/File Explorer (Native Preview).app, ad-hoc signed.
# Usage:  native/build-macos.sh [--test] [--install]
#   --test     also run the Rust tests and the C ABI smoke test
#   --install  copy the bundle into /Applications afterwards
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
OUT="$HERE/out"
APP_NAME="File Explorer (Native Preview)"
APP="$OUT/$APP_NAME.app"
RID="osx-$(uname -m | sed 's/x86_64/x64/')"
VERSION="$(sed -n 's/.*<Version>\(.*\)<\/Version>.*/\1/p' "$HERE/app/FileExplorer.csproj")"

RUN_TESTS=0
INSTALL=0
for arg in "$@"; do
  case "$arg" in
    --test) RUN_TESTS=1 ;;
    --install) INSTALL=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

step() { printf '\033[36m▸\033[0m %s\n' "$1"; }

step "Rust core"
cargo build --release --manifest-path "$HERE/core/Cargo.toml"
[[ $RUN_TESTS == 1 ]] && cargo test --release --manifest-path "$HERE/core/Cargo.toml"

step "C/C++ platform layer"
cmake -S "$HERE/platform" -B "$HERE/platform/build" -DCMAKE_BUILD_TYPE=Release >/dev/null
cmake --build "$HERE/platform/build"
[[ $RUN_TESTS == 1 ]] && ctest --test-dir "$HERE/platform/build" --output-on-failure

step "C# interface ($RID, self-contained)"
rm -rf "$OUT/publish"
dotnet publish "$HERE/app/FileExplorer.csproj" -c Release -r "$RID" --self-contained \
  -p:PublishSingleFile=false -p:DebugType=none -o "$OUT/publish" | grep -E "error|->" || true
[[ -x "$OUT/publish/FileExplorer" ]] || { echo "dotnet publish produced no executable" >&2; exit 1; }

step "Assembling $APP_NAME.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp -R "$OUT/publish/." "$APP/Contents/MacOS/"
if [[ -f "$ROOT/build/icon.icns" ]]; then
  cp "$ROOT/build/icon.icns" "$APP/Contents/Resources/icon.icns"
fi
[[ -d "$APP/Contents/MacOS/icons" ]] || echo "  ! no icons bundled: run 'npm run icons' in the repo root (see README)"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>File Explorer</string>
  <key>CFBundleDisplayName</key><string>$APP_NAME</string>
  <key>CFBundleIdentifier</key><string>com.matthewcoto.fileexplorer.native</string>
  <key>CFBundleExecutable</key><string>FileExplorer</string>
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
  <key>NSNetworkVolumesUsageDescription</key><string>File Explorer needs access to browse network shares.</string>
</dict>
</plist>
PLIST

step "Ad-hoc signing"
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict "$APP"

du -sh "$APP" | sed 's/^/  /'
if [[ $INSTALL == 1 ]]; then
  step "Installing to /Applications"
  rm -rf "/Applications/$APP_NAME.app"
  ditto "$APP" "/Applications/$APP_NAME.app"
fi
printf '\033[32mDone.\033[0m  %s\n' "$APP"
