# File Explorer

**Release** [y2027.4 SV v1.1.0](./package.json) · [BRIEF](./BRIEF.md) · [MIT License](./LICENSE)

Windows 11's File Explorer, rebuilt for macOS and Linux, with a Liquid Glass finish.

It is a real file manager — it reads your actual filesystem, copies, moves, renames,
compresses, trashes, drags files into other applications, and previews them. It uses
the genuine Windows 11 icon set, Fluent Design's own colour tokens and metrics, and
Explorer's exact interaction model, down to the type-ahead in the file list and the
`report (2).txt` collision naming.

It ships in two forms — a desktop app under Electron, and **a web version that is
also a real file manager**, reading and writing your actual folders through the
File System Access API. Same renderer, same pixels; only the backend differs.

## Download

Get `FileExplorer-<version>-universal.dmg` from the
[Releases page](https://github.com/Nostalgintosh/File-Explorer/releases). One disk
image runs natively on both Apple Silicon and Intel Macs.

1. Open the disk image and drag **File Explorer** onto **Applications**.
2. Open File Explorer from Applications.
3. **The first time only**, macOS may say it can't verify the app, because it isn't
   notarised by Apple. Open **System Settings ▸ Privacy & Security**, scroll down to
   the message about File Explorer, and click **Open Anyway**. It opens normally
   from then on.

If you open it straight from the disk image, it offers to move itself into
Applications. **Help ▸ Check for Updates…** (or ⋯ ▸ Check for updates) asks GitHub
for a newer release, but only when you choose it.

## Install on macOS from source

From a fresh checkout, [prepare the icon assets](#rebuilding-the-icons) first.

```bash
npm install && npm run install:mac
```

That builds `File Explorer.app`, ad-hoc signs it (Apple Silicon kills unsigned
arm64 binaries outright, so this isn't optional), clears the quarantine flag,
copies it to `/Applications`, and registers it with LaunchServices.

Then open it and choose **File Explorer ▸ Set Up File Explorer…** to turn on the
system integration:

| Switch | What it does |
|---|---|
| Finder right-click menu | Installs an "Open in File Explorer" Quick Action |
| Terminal command | Installs `explorer`, so `explorer .` opens the current directory |
| Full Disk Access | Opens the pane where you grant it; without it Desktop/Documents/Downloads can refuse to open |
| Global shortcut | A system-wide chord that opens a window from any app |
| Open at login | Starts it when you log in |

### You cannot replace Finder, and here is the proof

This was tested rather than assumed. On macOS 26:

```
LSSetDefaultRoleHandlerForContentType("public.folder", .all, <any bundle id>)
  -> OSStatus -50   (paramErr)
```

The same for `public.directory` and `com.apple.resolvable`. Hand-editing
`~/Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist`
doesn't work either — LaunchServices validates that file and keeps resolving
`public.folder` to `com.apple.finder`. The restriction is deliberate: it is what
stops an application silently taking over how the system opens folders.

By contrast, `public.volume` *does* accept a reassignment, which is a useful
signal that the folder refusal is a specific policy rather than a general one.

So Finder stays the default for double-clicking a folder. There is no setting,
no plist, and no supported API that changes this. Anything claiming otherwise is
describing a Mac with SIP disabled.

**What you get instead**, all verified working:

- **Open With ▸ File Explorer** on any folder — the app registers `public.folder`
  in its `Info.plist`, so it appears in the list
- **Finder right-click ▸ Quick Actions ▸ Open in File Explorer**
- **`explorer .`** from any terminal
- **`fileexplorer://`** URL scheme — `open "fileexplorer:///Users/me/Documents"`
- **A global shortcut** that opens a window from any app
- **Dock menu** with recent folders
- Full **drag-and-drop** to and from other applications

In practice that means File Explorer is one keystroke or one right-click away
from anywhere, which is how third-party file managers on macOS (Path Finder,
ForkLift, Commander One) all work — none of them replace Finder either.

## Run from source

[Prepare the icon assets](#rebuilding-the-icons) after cloning.

```bash
npm install && npm start
```

---

## The web version

[Prepare the icon assets](#rebuilding-the-icons) before the first build.

```bash
npm run web          # build and serve on http://localhost:5179
npm run build:web    # build only, into dist-web/
```

`dist-web/` is a static site. Drop it on any host — a domain root or a project
subpath, it doesn't need to be told which — and it is the same File Explorer,
running in a tab.

**It is not a demo.** The browser version reads and writes real files through the
File System Access API. Listing, stat, create, rename, copy and move with byte
progress, delete, the Recycle Bin, Compress to ZIP, recursive search, live folder
sizes, text and media previews, thumbnails, and dragging files in from the desktop
all operate on your disk.

### Connecting a folder

A page cannot see a filesystem it hasn't been handed, so the first thing the web
version asks for is a folder — your home directory gives you the full navigation
pane, since Quick access is built by looking for `Desktop`, `Documents`,
`Downloads`, `Pictures`, `Music` and `Movies` inside it. **This PC** is the list of
folders you have connected, and **Connect a folder…** in the navigation pane adds
another.

Connections persist: the directory handles are kept in IndexedDB. The *permission*
to use them may not — most browsers ask again each session, which is the point of
the mechanism and not something to route around, so the app asks up front rather
than opening onto a permission error.

### What it cannot do, and why

| Missing | Because |
|---|---|
| Shortcuts | There is no symlink call in the web platform. |
| Reveal in Finder | A page cannot drive the system file manager. |
| System Recycle Bin | Unreachable, so Delete moves items to a `.Trash` folder at the top of the connected folder they came from — which is what the XDG trash spec does per volume. |
| Drag files *out* | A page can't hand another application a real path. Dragging *in* works. |
| Disk capacity | The browser reports the origin's storage quota, not the volume's free space. Showing a wrong meter is worse than showing none, so there isn't one. |
| Live folder watching | No `fs.watch`; the open folder is polled every 4 seconds and its listing diffed. |
| Open With | The nearest equivalent is a new tab or a download, and that is what the menu offers. |

`compress` is the interesting one, because it *is* possible: the desktop build
shells out to `zip`, and the web build writes the archive itself in
[`webzip.js`](src/renderer/js/webzip.js) — real deflate through
`CompressionStream`, real central directory. `unzip -t` is happy with the result.

### Browser support

Chromium browsers — Chrome, Edge, Brave, Arc, Opera. Safari and Firefox have not
implemented the File System Access API; there, the app falls back to the
development mock so the interface is still walkable, and says so in the console.

### Privacy

The page's Content-Security-Policy is `connect-src 'none'`. The web version cannot
make a network request at all — not to its own origin, not anywhere — so nothing it
reads off your disk can leave the machine. This costs it nothing, because the File
System Access API isn't a network API in the first place.

It installs as a PWA and runs offline: a service worker caches the shell on install
and warms the 500-file 32px icon tier in the background, so a folder opened with no
connection still has its icons.

---

## What's in it

**Explorer's chrome, reproduced to the pixel** — a 40px title bar with a tab strip,
window buttons (traffic lights on the left on macOS), breadcrumb address bar that
switches to an editable path, the command bar, the navigation pane with its accent
selection pill, details and preview panes, and the status bar.

**All eight view modes** — Extra large / Large / Medium / Small icons, List, Details,
Tiles, Content — with resizable, sortable columns in Details.

**The context menus from Windows 11**, including the icon strip (cut / copy / paste /
rename / share / delete) at the top of a file's menu, hover-delayed submenus that
survive a diagonal pointer path, and full keyboard navigation with type-ahead.

**Real file operations** — create, rename, copy, move, compress to ZIP, symlink,
trash and permanent delete, all with Explorer's error messages and a cancellable
transfer dialog that reports genuine byte progress.

**Cloud storage in the navigation pane** — iCloud Drive, Google Drive, Proton
Drive, OneDrive, Dropbox, Box, MEGA and pCloud are detected automatically from
`~/Library/CloudStorage`, each with its own application's icon. Machine-made
directory names are hidden: `~/Library/CloudStorage/GoogleDrive-me@gmail.com`
shows as **Google Drive** in the tab, breadcrumb, search box and details pane,
and the account appears on hover. Google's and Proton's cloud-native documents
(`.gdoc`, `.gsheet`, `.protonsheet`…) get the right icon and type name.

**Finder habits, kept** — Space for Quick Look, `⌘↑` to go up, `⌘↓` to open,
`⌘⌫` to trash, `⌘⇧G`-style path entry via `⌘L`, Reveal in Finder, Open With, and
native drag-out so dropping a file onto Mail or Slack sends the real file.

**Performance that holds up** — a 12,000-file directory loads in under 100ms and keeps
about 35 DOM nodes alive through virtualised rendering, in row *and* grid layouts.

---

## Cloud storage

Since macOS 12.3 every File Provider service mounts under
`~/Library/CloudStorage` in a directory named `<Provider>-<account>`, so the
sidebar is built by scanning that one place. iCloud Drive is the exception and
still lives in `~/Library/Mobile Documents`.

Icons come from each provider's own installed application, extracted once with
`sips` and cached in the app's support directory. Two alternatives were tried
and rejected:

- **`app.getFileIcon()`** hangs on File Provider paths, which would freeze the
  app during startup.
- **Stripping the macOS rounded-square container** to get a bare logo is
  unreliable — Proton's icon has gradient noise in the white that turns to
  speckle when keyed out. The unmodified app icon is authentic, recognisable,
  and is also what Windows 11 shows for third-party cloud providers in its own
  sidebar.

When a provider's desktop client isn't installed, the entry falls back to the
bundled Windows cloud-folder icon.

---

## Liquid Glass

The glass is not guesswork. Apple's own WWDC25 press stills were sampled pixel-by-pixel
across a panel edge, which gives this profile from outside in:

| Position | Luminance | Meaning |
|---|---|---|
| backdrop | 123 | the desktop behind |
| edge + 0px | 113 | a thin **dark** contact shadow |
| edge + 2px | 182 | the **bright** specular rim |
| interior | 141 | body, ~15% lighter than the backdrop |

So a glass edge is three strokes — shadow, highlight, body — not one. Reproducing only
the highlight is what makes most "glassmorphism" read as flat frosting. Those measured
values live in `src/renderer/styles/tokens.css` as `--glass-rim`, `--glass-edge-shadow`
and friends, and `.glass--rim` composes them into a single box-shadow.

On top of that: a refraction ring (a second, harder-blurred backdrop masked to the outer
12px, where a real lens bends light most), and a specular sheen that tracks the pointer.

**Chrome is glassy; content is not.** Windows 11 and macOS Tahoe both make this call, and
for the same reason: text on a moving wallpaper is unreadable no matter how good the blur
is. The title bar, toolbars, sidebar and flyouts are translucent; the file list stays
near-opaque. Right-click ▸ Liquid Glass sets the intensity (Subtle / Balanced / Vivid) or
turns it off entirely.

### How it degrades

The backdrop tier is probed at startup, and the design has a real state for each:

| Tier | When | What you get |
|---|---|---|
| `vibrancy` | macOS | native `NSVisualEffectView` behind the window |
| `transparent` | Linux with a compositor | a see-through window, blurred in CSS |
| `opaque` | Linux without one | Windows 11's solid Mica surfaces |

The opaque tier is not a broken state — it is exactly what Explorer looks like with
transparency effects switched off in Windows Settings.

---

## Layout

```
src/
  main/                 Electron main process — no UI, all filesystem access
    main.js             windows, IPC registration, native menu, app lifecycle
    preload.mjs         the only renderer↔main bridge; every call is named
    fs-service.js       directory reads, stat, recursive size, search
    ops.js              create / rename / copy / move / trash / compress
    places.js           sidebar model: known folders, drives, network, trash
    shell-service.js    thumbnails, open, Open With, recents, clipboard
    platform.js         backdrop-tier probing
    cloud.js            cloud-provider discovery and icon extraction
    macos.js            Dock menu, URL scheme, hotkey, LaunchServices, Quick Action
    store.js            settings, pinned, favorites, recents (atomic writes)
    watcher.js          coalesced fs.watch per tab

  renderer/
    index.html          the shell; strict CSP, no network access at all
    styles/
      tokens.css        Fluent Design tokens, transcribed from WinUI
      glass.css         the Liquid Glass material
      base.css          reset, app shell, scrollbars, focus rings
      chrome.css        title bar, tabs, address bar, command bar, status bar
      sidebar.css       navigation pane
      content.css       all eight view modes + the Home page
      menus.css         context menus, dialogs, toasts, transfers
      panes.css         details pane, preview pane, Quick Look
    js/
      app.js            controller: navigation, actions, shortcuts, wiring
      state.js          observable store: tabs, history, selection, settings
      fileview.js       the file list in every view mode
      virtual.js        windowed rendering for large directories
      home.js           the Home page
      sidebar.js        navigation tree
      chrome.js         title bar, address bar, command bar, status bar
      panes.js          details + preview panes
      menu.js           menu engine (positioning, submenus, keyboard)
      menudefs.js       menu structures, declarative
      dialog.js         dialogs, toasts, transfer progress
      quicklook.js      spacebar preview
      setup.js          the macOS system-integration panel
      fileicons.js      extension → Windows icon mapping, type names
      glyphs.js         UI icons, hand-built to match Segoe Fluent Icons
      util.js           formatting (Explorer's exact strings) and DOM helpers
      webfs.js          the web backend: `window.explorer` over the File
                        System Access API, plus the connect-a-folder panel
      webzip.js         a ZIP writer, for Compress in the browser
      devmock.js        in-memory backend for browsers without the API

scripts/
  dev-server.mjs        serves the repo, for iterating on the UI
  build-web.mjs         the static web build (and `--serve` to preview it)
  convert-icons.mjs     the Windows 11 icon pack → assets/icons
  install-macos.mjs     build, sign, install to /Applications
```

The renderer is host-agnostic on purpose. `app.js` picks a backend once, at boot:
the Electron preload if it's there, then `webfs.js` if the browser has the File
System Access API, then the mock. Nothing else in the renderer knows which it got.

### Where the code lives

Views render from the store and never mutate it; everything that changes state goes
through an action in `app.js`. That is why the command bar, the context menus, the
native menu bar and the keyboard shortcuts can't drift apart — they all call the same
action object.

The renderer has no filesystem access and no network access. `preload.mjs` exposes a
fixed set of named operations, so nothing the renderer displays can talk it into reading
an arbitrary path.

---

## Development

```bash
npm start          # run under Electron against your real filesystem
npm run dev        # same, plus renderer console output in the terminal
npm test           # file-operation and version tests (plain Node, no Electron)
```

To run a source checkout beside an installed copy, give it its own profile —
otherwise the single-instance lock hands every launch to the installed app:

```bash
FILE_EXPLORER_PROFILE=/tmp/fe-dev npm run dev
```

The UI can also be developed in a plain browser, which is much faster to iterate on:

```bash
node scripts/dev-server.mjs
```

then open <http://localhost:5178/src/renderer/index.html>. This serves the repo as
it is, CSP included, and with no Electron preload present `app.js` installs the web
backend — so what you get is the web version against your real folders, not a
preview of the desktop one. In a browser without the File System Access API it
falls back to `devmock.js`, an in-memory filesystem that exercises every icon family
and view mode.

To check the *built* site — its own paths, service worker and CSP — use
`npm run web` instead.

### Rebuilding the icons

The Windows icon pack is a separate build input. Install ImageMagick and run these
commands from the repository root to download the pinned source and generate the
renderer and web icons. If you already have `WindowsIcons-main.zip`, skip the
`curl` command and extract your existing archive instead.

```bash
curl -fL https://codeload.github.com/HaydenReeve/WindowsIcons/tar.gz/9442e3ef014520d4337409a24be10b970a36d66b -o WindowsIcons.tar.gz
mkdir -p extracted/WindowsIcons-main build
tar -xzf WindowsIcons.tar.gz --strip-components=1 -C extracted/WindowsIcons-main
npm run icons
magick assets/icons/folders/explorer.png -resize 1024x1024 build/icon.png
```

For an existing `WindowsIcons-main.zip`, run `unzip -q WindowsIcons-main.zip -d extracted`
in place of the `tar` command above.

On macOS, also generate the app bundle icon before packaging:

```bash
iconset=$(mktemp -d)/Explorer.iconset
mkdir "$iconset"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" build/icon.png --out "$iconset/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z "$double" "$double" build/icon.png --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o build/icon.icns
```

Each `.ico` holds several frames; the script emits a 256px PNG and a 32px PNG taken from
the pack's own hand-tuned 32px frame, because a downscaled 256px bitmap looks muddy at
list-row sizes.

### Packaging

```bash
npm run install:mac  # build + sign + install to /Applications
npm run dist:dmg     # universal (Apple Silicon + Intel) disk image in dist/
npm run build:mac    # build only, leaves the bundle in dist/
npm run dist:linux   # AppImage, .deb, .rpm
npm run build:web    # static site in dist-web/
```

`dist:dmg` builds an x64 and an arm64 app, merges them into one universal
bundle, ad-hoc signs it (`scripts/after-pack.cjs`), and packs it into a compressed
disk image whose window shows a drag-to-Applications arrow and the Open Anyway
step. The window art is `build/background.png`; regenerate it with
`npm run dmg:background` (needs ImageMagick).

The macOS build is ad-hoc signed. Distributing it to other machines
needs a Developer ID certificate and notarisation; set `mac.identity` in
`package.json` and turn `hardenedRuntime` back on.

The Linux build registers `inode/directory`, so "Open containing folder" from other
applications can land here.

---

## Notes and limits

- **Fonts.** Windows uses Segoe UI Variable, which can't be redistributed. The stack in
  `tokens.css` uses it when present and falls back to the system UI face otherwise.
  Installing [Selawik](https://github.com/microsoft/Selawik) or Inter gets closer.
- **Share.** There is no system share sheet on macOS or Linux equivalent to Windows',
  so Share copies the selected paths and says so rather than failing quietly.
- **Shortcuts** are POSIX symlinks, the closest analogue to a `.lnk`.
- **Window buttons.** The macOS desktop app uses the native traffic lights at the
  top left. On Linux and the web, choose a layout under Display settings ▸ Window buttons.
- **Compress** shells out to `zip`, which ships with macOS and virtually every Linux
  desktop; the `.deb`/`.rpm` declare it as a dependency. The web build writes the
  archive itself instead.
- **Trash on Linux** follows the XDG spec via Electron's `shell.trashItem`.
- **The web version** is the desktop one minus the things a browser has no call for;
  [what those are, and why](#what-it-cannot-do-and-why) is above. It reads and writes
  real files, and it cannot reach the network.

## Credits

Icons from the [Windows 11 icon pack](https://github.com/HaydenReeve/WindowsIcons),
extracted from `imageres.dll`, `shell32.dll`, `ddores.dll` and Windows apps. Traffic
light colours from the `macos-titlebar` GTK theme. Liquid Glass values measured from
Apple's WWDC25 press images, which are used here as design reference only and are not
redistributed in the app.

File Explorer is [MIT licensed](./LICENSE). See [BRIEF.md](./BRIEF.md) for the release and source information.
