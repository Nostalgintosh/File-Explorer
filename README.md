# File Explorer

**Release** [y2027.4 SV v2.1.1](./Cargo.toml) · [BRIEF](./BRIEF.md) · [MIT License](./LICENSE)

Windows 11's File Explorer, rebuilt for macOS as a native app, written in Rust.

It is a real file manager. It reads your actual filesystem; copies, moves, renames,
compresses, extracts and trashes; and previews files with Quick Look. It uses the
genuine Windows 11 icon set, Fluent Design's own colour tokens and metrics, and
Explorer's interaction model, down to type-ahead in the file list and
`report (2).txt` collision naming.

Version 2 replaces the earlier Electron/HTML app. That code is kept on the
[`archive/electron`](https://github.com/Nostalgintosh/File-Explorer/tree/archive/electron)
branch, and its releases stay under the `y2027.4-SV-v1.x` tags.

## Download

The [Releases page](https://github.com/Nostalgintosh/File-Explorer/releases) has
two downloads. Both hold the same app, which runs natively on Apple Silicon and
Intel Macs (macOS 13 or later). Pick one:

- **`FileExplorer-<version>-universal.pkg`, the installer.** Double-click it and
  follow the steps; it puts File Explorer in Applications, replacing an older
  copy. It asks for an administrator password.
- **`FileExplorer-<version>-universal.dmg`, the disk image.** Open it and drag
  **File Explorer** onto **Applications**.

**The first time only**, macOS may refuse to open the installer or the app,
because neither is notarised by Apple. Open **System Settings ▸ Privacy &
Security**, scroll down to the message about File Explorer, and click **Open
Anyway**.

## Using it in place of Finder

**⋯ ▸ Use as default file browser** (also in the folder background's right-click
menu) makes File Explorer the Mac's file viewer. After that:

- **"Show in Finder" in every app** opens File Explorer with the item selected.
  Apps ask AppKit to reveal files, and AppKit sends that request to the app named
  by the `NSFileViewer` setting, which this switch sets. That covers Brave and
  other Chromium browsers, Photoshop, Illustrator, Premiere Pro, Xcode and
  `open -R`.
- **Folders other apps open in Finder** come over too: Maya, Blender, scripts,
  `open ~/Folder` in Terminal, and folders double-clicked on the desktop.
  macOS always gives those to Finder (it refuses to make any other app the
  `public.folder` handler, error `-50`), so File Explorer watches for new
  Finder windows, asks Finder which folder each one shows, closes it and opens
  the folder itself. This needs two permissions, both asked for when you turn
  the switch on: **Accessibility** (to notice the new window) and
  **Automation ▸ Finder** (to ask for its folder). Until Accessibility is on,
  the **⋯** menu shows **Catch folders opened in Finder…**. It works while
  File Explorer is running.
- **Disks and volumes** you open from other apps open in File Explorer
  (the `com.apple.mount-point` handler).
- **Open With ▸ File Explorer** works on any folder, since the app declares
  `public.folder` in its `Info.plist`.

Finder keeps running underneath as a subsystem: it still draws the desktop and
owns the Trash. Some places stay in Finder on purpose: the Trash, AirDrop,
Recents and Network, Finder windows already open when File Explorer starts,
and **Show in Finder** from File Explorer itself. Hold **Option** while a
folder opens to keep it in Finder.

Turn the same switch off and everything goes back to Finder.

## What's in it

- **Explorer's chrome**: a title bar with tabs (traffic lights on the left), back,
  forward, up and refresh, an editable address bar, search, the Windows 11
  command bar (New ▾, cut / copy / paste / rename / share / delete, Sort ▾,
  View ▾, ⋯), the navigation pane, the preview pane and the status bar.
- **Home**, with Quick access cards and Recent / Favorites lists.
- **Details view**: resizable, sortable columns; folders first; natural
  ordering (`file2` before `file10`).
- **The Windows 11 context menus**, with the icon strip at the top of a file's menu,
  submenus, check and radio items, and keyboard accelerators.
- **File operations**: new folder and new file, rename (also several items at
  once), copy and move with a cancellable progress dialog, Move to Trash and
  permanent delete, Compress to ZIP, Extract all, symlink shortcuts, Copy as path,
  Open in Terminal and Properties with a live folder size.
- **Cloud storage in the navigation pane**: iCloud Drive and every File Provider
  service under `~/Library/CloudStorage` (Google Drive, Proton Drive, OneDrive,
  Dropbox and others), with friendly names and their own icons.
- **Light, dark or system theme.**
- **Finder habits kept**: Space for Quick Look, Control-click for the context menu, `⌘↑` to go up, `⌘↓` to open, `⌘⌫` to trash, `⌘L` to edit
  the path, `⌘T` / `⌘W` for tabs, and `⇧⌘.` for hidden files.

## Building from source

You need [rustup](https://rustup.rs) (stable, with the `aarch64-apple-darwin` and
`x86_64-apple-darwin` targets), the Xcode command-line tools and Python 3.
ImageMagick is needed only to regenerate the icons.

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
```

The icons come from a separate pack and aren't committed. Unpack it and convert it
once:

```bash
unzip -q -o WindowsIcons-main.zip -d extracted && python3 tools/convert-icons.py
```

Run the app straight from the workspace:

```bash
cargo run -p file-explorer --release
```

Build, test and package:

```bash
scripts/build-macos.sh --test --dmg --pkg
```

| Flag | What it does |
|---|---|
| `--test` | runs `cargo test --workspace` first |
| `--install` | copies the app to `/Applications` and registers it with LaunchServices |
| `--dmg` | writes `target/macos/FileExplorer-<version>-universal.dmg` |
| `--pkg` | writes `target/macos/FileExplorer-<version>-universal.pkg`, an installer for `/Applications` |
| `--dev` | builds "File Explorer Dev" with its own bundle id, so it sits beside the installed app |

The bundle is a universal binary (`lipo` of both architectures), stripped and
ad-hoc signed. Apple Silicon refuses unsigned arm64 binaries, so signing isn't
optional. The DMG is laid out by [dmgbuild](https://github.com/dmgbuild/dmgbuild),
which `scripts/make_dmg.py` installs on first use into `target/dmg-venv`. The
installer is made by `scripts/make_pkg.py` with Apple's `pkgbuild` and
`productbuild`; it is unsigned, since there's no Developer ID certificate.

### Where the code lives

| Path | What it is |
|---|---|
| `crates/core` | `fe_core`: listing, natural sort, folder sizes, file operations and the Home store. Plain Rust, no UI. |
| `crates/platform` | `fe_platform`: the macOS layer through `objc2`. Quick Look thumbnails, Finder icons, Trash, opening files, the default-file-viewer switch, Apple Event handlers and catching Finder windows. |
| `crates/app` | The `file-explorer` binary: the [Slint](https://slint.dev) interface (`ui/*.slint`) and its controller (`src/window.rs`). |
| `crates/app/data` | Glyph paths and the extension-to-icon map, as JSON. |
| `scripts/` | `build-macos.sh`, `make_dmg.py` and `make_pkg.py`. |
| `tools/` | `convert-icons.py`, `make-dmg-background.py` and `port-ui-assets.py` (regenerates `crates/app/data` from the archived Electron sources). |

## Notes and limits

- **Fonts.** Windows uses Segoe UI Variable, which can't be redistributed; the app
  uses the system UI face.
- **Share** copies the selected paths to the clipboard and says so.
- **Shortcuts** are symlinks, the closest thing to a `.lnk`.
- **Compress and Extract** use the `zip` and `ditto` tools that ship with macOS.
- **macOS only** for now. `fe_core` is portable; the interface and platform layer
  are where a Linux or Windows port would start.

## Credits

Icons from the [Windows 11 icon pack](https://github.com/HaydenReeve/WindowsIcons),
extracted from `imageres.dll`, `shell32.dll`, `ddores.dll` and Windows apps. The
interface is drawn with [Slint](https://slint.dev).

File Explorer is [MIT licensed](./LICENSE). See [BRIEF.md](./BRIEF.md) for the release and source information.
