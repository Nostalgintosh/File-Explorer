# Build the native File Explorer and assemble one universal macOS app bundle
# (Apple silicon + Intel):
#
#   Rust core (native/core)          -> libfe_core.dylib       (C ABI, lipo of both targets)
#   C/C++ platform (native/platform) -> libfe_platform.dylib   (C ABI, Objective-C++)
#                                    -> FileExplorer           (C launcher, hosts .NET)
#   C# Avalonia UI (native/app)      -> one self-contained .NET publish per architecture
#
# Bundle layout:
#   Contents/MacOS/FileExplorer   the universal launcher (platform/macos/launcher.c)
#   Contents/MacOS/arm64/         .NET runtime + app for Apple silicon
#   Contents/MacOS/x64/           .NET runtime + app for Intel; files identical to
#                                 arm64's are symlinks to them
#
# Output: native/out/File Explorer (Native Preview).app, ad-hoc signed.
# Usage:  native/build-macos.sh [--test] [--install] [--dmg]
#   --test     also run the Rust tests and the C ABI smoke test (natively and,
#              where Rosetta is installed, as Intel)
#   --install  copy the bundle into /Applications afterwards
#   --dmg      also package it as a drag-to-install DMG (native/make-dmg.sh)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
OUT="$HERE/out"
APP_NAME="File Explorer (Native Preview)"
APP="$OUT/$APP_NAME.app"
VERSION="$(sed -n 's/.*<Version>\(.*\)<\/Version>.*/\1/p' "$HERE/app/FileExplorer.csproj")"
RUST_TARGETS=(aarch64-apple-darwin x86_64-apple-darwin)
DOTNET_ARCHS=(arm64 x64)

RUN_TESTS=0
INSTALL=0
MAKE_DMG=0
for arg in "$@"; do
  case "$arg" in
    --test) RUN_TESTS=1 ;;
    --install) INSTALL=1 ;;
    --dmg) MAKE_DMG=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

step() { printf '\033[36m▸\033[0m %s\n' "$1"; }

# Cross-compiling needs rustup's toolchain (a Homebrew rustc has only the host's std).
if command -v rustup >/dev/null; then
  CARGO="$(rustup which cargo)"
  export RUSTC="$(rustup which rustc)" RUSTDOC="$(rustup which rustdoc)"
  rustup target add "${RUST_TARGETS[@]}" >/dev/null 2>&1 || true
else
  echo "rustup is required to build both architectures (https://rustup.rs)" >&2
  exit 1
fi

step "Rust core (${RUST_TARGETS[*]})"
for target in "${RUST_TARGETS[@]}"; do
  "$CARGO" build --release --manifest-path "$HERE/core/Cargo.toml" --target "$target"
done
mkdir -p "$HERE/core/target/universal"
slices=()
for target in "${RUST_TARGETS[@]}"; do slices+=("$HERE/core/target/$target/release/libfe_core.dylib"); done
lipo -create "${slices[@]}" -output "$HERE/core/target/universal/libfe_core.dylib"
[[ $RUN_TESTS == 1 ]] && "$CARGO" test --release --manifest-path "$HERE/core/Cargo.toml"

step "C/C++ platform layer and launcher (arm64 + x86_64)"
cmake -S "$HERE/platform" -B "$HERE/platform/build" -DCMAKE_BUILD_TYPE=Release >/dev/null
cmake --build "$HERE/platform/build"
if [[ $RUN_TESTS == 1 ]]; then
  ctest --test-dir "$HERE/platform/build" --output-on-failure
  if arch -x86_64 /usr/bin/true 2>/dev/null; then
    echo "  abi_smoke as Intel (Rosetta):"
    arch -x86_64 "$HERE/platform/build/abi_smoke" | tail -1 | sed 's/^/    /'
  fi
fi

for a in "${DOTNET_ARCHS[@]}"; do
  step "C# interface (osx-$a, self-contained)"
  rm -rf "$OUT/publish-$a"
  dotnet publish "$HERE/app/FileExplorer.csproj" -c Release -r "osx-$a" --self-contained \
    -p:PublishSingleFile=false -p:DebugType=none -o "$OUT/publish-$a" | grep -E "error|->" || true
  [[ -f "$OUT/publish-$a/FileExplorer.dll" && -f "$OUT/publish-$a/libhostfxr.dylib" ]] || {
    echo "dotnet publish for osx-$a is incomplete" >&2; exit 1; }
done

step "Assembling $APP_NAME.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$HERE/platform/build/FileExplorer" "$APP/Contents/MacOS/FileExplorer"
for a in "${DOTNET_ARCHS[@]}"; do
  cp -R "$OUT/publish-$a" "$APP/Contents/MacOS/$a"
  rm -f "$APP/Contents/MacOS/$a/FileExplorer"   # the per-arch apphost: the launcher replaces it
done
# Most of the two trees are the same bytes (IL assemblies, icons, universal
# native libraries). Keep one copy; the Intel tree links to it. The app's own
# assembly and its runtime/deps manifests stay real files, so the runtime
# never resolves the Intel app into the arm64 folder.
shared=0
list="$OUT/x64-files.list"
find "$APP/Contents/MacOS/x64" -type f -print0 >"$list"
while IFS= read -r -d '' file; do
  rel="${file#"$APP/Contents/MacOS/x64/"}"
  twin="$APP/Contents/MacOS/arm64/$rel"
  name="${rel##*/}"
  case "$name" in FileExplorer.dll|*.deps.json|*.runtimeconfig.json) continue ;; esac
  if [[ -f "$twin" ]] && cmp -s "$file" "$twin"; then
    slashes="${rel//[^\/]/}"; depth=${#slashes}
    up="../"; for ((i = 0; i < depth; i++)); do up="../$up"; done
    ln -sf "${up}arm64/$rel" "$file"
    shared=$((shared + 1))
  fi
done <"$list"
rm -f "$list"
echo "  $shared files shared between the arm64 and x64 trees"

if [[ -f "$ROOT/build/icon.icns" ]]; then
  cp "$ROOT/build/icon.icns" "$APP/Contents/Resources/icon.icns"
fi
[[ -d "$APP/Contents/MacOS/arm64/icons" ]] || echo "  ! no icons bundled: run 'npm run icons' in the repo root (see README)"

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
[[ $MAKE_DMG == 1 ]] && "$HERE/make-dmg.sh"
printf '\033[32mDone.\033[0m  %s\n' "$APP"
