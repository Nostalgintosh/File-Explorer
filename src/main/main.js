/**
 * File Explorer — main process.
 *
 * The renderer draws the tab strip in the title bar. On macOS, AppKit owns the
 * close, minimize and zoom/full-screen buttons.
 */
import { app, BrowserWindow, ipcMain, nativeTheme, dialog, shell, Menu, screen, nativeImage, net } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import fsp from 'node:fs/promises';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import * as fsService from './fs-service.js';
import * as ops from './ops.js';
import * as places from './places.js';
import * as shellService from './shell-service.js';
import * as store from './store.js';
import * as watcher from './watcher.js';
import { IS_MAC, backdropTier, macOSMajor, desktopEnvironment } from './platform.js';
import * as macos from './macos.js';
import { setIconCacheDir } from './cloud.js';
import { compareVersions, versionFromTag } from './version.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

/** Release identity, read from the bundled package.json so it can't drift. */
const PKG = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  } catch {
    return {};
  }
})();
const RELEASE = {
  version: PKG.version || app.getVersion(),
  label: PKG.releaseLabel || `v${PKG.version || app.getVersion()}`,
  repo: 'https://github.com/Nostalgintosh/File-Explorer',
};

/** Only these hosts may be opened from inside the app's own UI. */
const EXTERNAL_ALLOWED = /^https:\/\/(github\.com|www\.github\.com)\//;

/**
 * Ask GitHub for the latest published release. Runs only when the user picks
 * Check for Updates; the app never phones home on its own.
 */
async function checkForUpdates() {
  const api = RELEASE.repo.replace('https://github.com/', 'https://api.github.com/repos/') + '/releases/latest';
  try {
    const response = await net.fetch(api, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'File-Explorer' } });
    if (response.status === 404) return { ok: true, current: RELEASE.version, latest: null, newer: false, url: `${RELEASE.repo}/releases` };
    if (!response.ok) return { ok: false, error: `GitHub answered ${response.status}.` };
    const data = await response.json();
    // Tags look like "y2027.4-SV-v1.0.2"; the version is the part after the last 'v'.
    const tag = String(data.tag_name || '');
    const latest = versionFromTag(tag);
    const dmg = (data.assets || []).find((a) => /\.dmg$/i.test(a.name));
    return {
      ok: true,
      current: RELEASE.version,
      latest,
      name: data.name || tag,
      newer: compareVersions(latest, RELEASE.version) > 0,
      url: data.html_url || `${RELEASE.repo}/releases`,
      download: dmg?.browser_download_url || null,
    };
  } catch (err) {
    return { ok: false, error: 'Couldn’t reach GitHub. Check your internet connection and try again.' };
  }
}

/** Backdrop tier is probed once at startup and handed to every window. */
let TIER = 'opaque';

/* ------------------------------------------------------------------ windows */

const windows = new Set();

function createWindow(startPath = null) {
  const saved = store.get().window;
  const display = screen.getPrimaryDisplay().workAreaSize;

  /** @type {Electron.BrowserWindowConstructorOptions} */
  const options = {
    width: Math.min(saved.width || 1280, display.width),
    height: Math.min(saved.height || 820, display.height),
    minWidth: 680,
    minHeight: 420,
    show: false,
    frame: IS_MAC,
    titleBarStyle: IS_MAC ? 'hiddenInset' : 'hidden',
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // required for an ESM preload
      spellcheck: false,
    },
  };

  if (TIER === 'vibrancy') {
    // NSVisualEffectView behind the whole window. 'under-window' is the material
    // that reads closest to Windows 11's Mica: it samples the desktop, not the
    // windows behind it, so the tint stays calm while other apps move around.
    options.vibrancy = 'under-window';
    options.visualEffectState = 'followWindow';
    options.transparent = true;
  } else if (TIER === 'transparent') {
    options.transparent = true;
  } else {
    options.backgroundColor = nativeTheme.shouldUseDarkColors ? '#202020' : '#f3f3f3';
  }

  if (saved.x != null && saved.y != null) {
    // Only restore the position if that screen area still exists.
    const inBounds = screen.getAllDisplays().some((d) => {
      const b = d.workArea;
      return saved.x >= b.x - 40 && saved.x < b.x + b.width && saved.y >= b.y - 40 && saved.y < b.y + b.height;
    });
    if (inBounds) Object.assign(options, { x: saved.x, y: saved.y });
  }

  const win = new BrowserWindow(options);
  windows.add(win);

  win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'), {
    query: startPath ? { path: startPath } : {},
  });

  win.once('ready-to-show', () => {
    if (saved.maximized) win.maximize();
    win.show();
  });

  const persistBounds = () => {
    if (win.isDestroyed() || win.isMinimized()) return;
    const maximized = win.isMaximized();
    const b = win.getNormalBounds();
    store.set({ window: { width: b.width, height: b.height, x: b.x, y: b.y, maximized } });
  };
  win.on('resize', persistBounds);
  win.on('move', persistBounds);

  // The renderer restyles its window buttons and shadow on focus change.
  const relay = (channel, payload) => !win.isDestroyed() && win.webContents.send(channel, payload);
  win.on('maximize', () => relay('window:state', { maximized: true }));
  win.on('unmaximize', () => relay('window:state', { maximized: false }));
  win.on('enter-full-screen', () => relay('window:state', { fullScreen: true }));
  win.on('leave-full-screen', () => relay('window:state', { fullScreen: false }));
  win.on('focus', () => relay('window:focus', true));
  win.on('blur', () => relay('window:focus', false));

  win.on('closed', () => {
    for (const key of [...winWatchKeys(win)]) watcher.unwatch(key);
    windows.delete(win);
  });

  // In dev, surface renderer console output and load failures in the terminal.
  // Without this a renderer exception is invisible unless devtools are open.
  if (process.argv.includes('--dev')) {
    const LEVELS = ['debug', 'info', 'warning', 'error'];
    win.webContents.on('console-message', (event, level, message, line, source) => {
      const file = source ? source.split('/').pop() : '?';
      console.log(`[renderer:${LEVELS[level] || level}] ${message}  (${file}:${line})`);
    });
    win.webContents.on('did-fail-load', (event, code, description, url) => {
      console.error(`[renderer] failed to load ${url}: ${description} (${code})`);
    });
    win.webContents.on('render-process-gone', (event, details) => {
      console.error('[renderer] process gone:', details.reason);
    });
    win.webContents.on('preload-error', (event, path, error) => {
      console.error('[preload] error in', path, error);
    });
  }

  // External links open in the user's browser, never inside the app shell.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  return win;
}

/** Bring an existing window forward, or make one. Used by the global hotkey. */
function focusOrCreateWindow() {
  const win = BrowserWindow.getFocusedWindow() || [...windows][0];
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    app.focus({ steal: true });
    win.focus();
  } else {
    createWindow();
  }
}

/** Rebuild the Dock menu from the current recents list. */
function refreshDockMenu() {
  if (!IS_MAC) return;
  macos.updateDockMenu({
    recents: store.get().recents,
    onOpen: (target) => openInExistingOrNew(target),
    onNewWindow: () => createWindow(),
  });
}

/**
 * Open a path the OS handed us: a folder opens in a new tab of the focused
 * window, a file opens a window on its parent folder.
 */
async function openInExistingOrNew(target) {
  let dir = target;
  try {
    if (!(await fsp.stat(target)).isDirectory()) dir = path.dirname(target);
  } catch {
    return;
  }
  const win = BrowserWindow.getFocusedWindow() || [...windows][0];
  if (win && !win.isDestroyed()) {
    win.webContents.send('menu:command', `open-path:${dir}`);
    if (win.isMinimized()) win.restore();
    win.focus();
  } else {
    createWindow(dir);
  }
}

/**
 * The location a launch asked us to open, or null when it asked for nothing.
 *
 * `argv[0]` is our own executable — an absolute path, but never a location, so
 * the search starts at 1. Anything that survives has to exist on disk: a stale
 * path or an argument that merely looks like one means "just come forward".
 */
async function locationFromArgv(argv) {
  for (const arg of argv.slice(1)) {
    if (!arg.startsWith('/') || arg.startsWith('--')) continue;
    try {
      await fsp.stat(arg);
      return arg;
    } catch {
      // Not something we can open; keep looking.
    }
  }
  return null;
}

/** Watch keys are namespaced per window so closing one doesn't unwatch another. */
const watchKeysByWindow = new Map();
const winWatchKeys = (win) => watchKeysByWindow.get(win.id) || new Set();

/* ---------------------------------------------------------------------- IPC */

/** Wrap a handler so an unexpected throw becomes a rejected result, not a crash. */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await fn(event, ...args);
    } catch (err) {
      return { ok: false, error: fsService.humanError(err) };
    }
  });
}

function registerIpc() {
  /* --- environment ---------------------------------------------------- */
  handle('env:info', async () => ({
    ok: true,
    platform: process.platform,
    nativeWindowButtons: IS_MAC,
    tier: TIER,
    macOS: macOSMajor(),
    desktop: desktopEnvironment(),
    home: os.homedir(),
    userName: os.userInfo().username,
    fullName: os.userInfo().username,
    hostName: os.hostname(),
    version: RELEASE.version,
    releaseLabel: RELEASE.label,
    repo: RELEASE.repo,
    packaged: app.isPackaged,
    arch: process.arch,
    firstRun: !store.get().welcomed,
    // Launched straight off the disk image: offer to move into Applications.
    runningFromDiskImage: IS_MAC && app.isPackaged && !app.isInApplicationsFolder() && app.getPath('exe').startsWith('/Volumes/'),
    sep: path.sep,
    dark: nativeTheme.shouldUseDarkColors,
    versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
  }));

  /* --- reading -------------------------------------------------------- */
  handle('fs:read', async (event, dir, opts) => {
    const settings = store.get();
    const result = await fsService.readDirectory(dir, { showHidden: opts?.showHidden ?? settings.showHidden });
    if (!result.error) {
      store.pushRecent({ path: result.path, name: path.basename(result.path) || result.path, isDir: true, action: 'visited' });
      refreshDockMenu();
    }
    return { ok: !result.error, ...result };
  });

  handle('fs:stat', (event, target) => fsService.statPath(target));
  handle('fs:childCount', async (event, target) => ({ ok: true, count: await fsService.childCount(target) }));
  handle('fs:diskSpace', async (event, target) => ({ ok: true, space: await fsService.diskSpace(target) }));
  handle('fs:linkTarget', async (event, target) => ({ ok: true, target: await fsService.linkTarget(target) }));
  handle('fs:textPreview', (event, target, max) => fsService.readTextPreview(target, max));

  const folderSizes = new Map();
  handle('fs:folderSize', async (event, target, token) => {
    const signal = { cancelled: false };
    folderSizes.set(token, signal);
    const send = (p) => event.sender.isDestroyed() || event.sender.send('fs:folderSize:progress', { token, ...p });
    try {
      const result = await fsService.folderSize(target, send, 15000, signal);
      return { ok: true, ...result };
    } finally {
      folderSizes.delete(token);
    }
  });
  handle('fs:folderSize:cancel', (event, token) => {
    const signal = folderSizes.get(token);
    if (signal) signal.cancelled = true;
    return { ok: true };
  });

  const searches = new Map();
  handle('fs:search', async (event, root, query, token) => {
    const signal = { cancelled: false };
    searches.set(token, signal);
    const send = (batch) => event.sender.isDestroyed() || event.sender.send('fs:search:results', { token, entries: batch });
    try {
      const result = await fsService.search(root, query, send, { showHidden: store.get().showHidden, signal });
      return { ok: true, ...result };
    } finally {
      searches.delete(token);
    }
  });
  handle('fs:search:cancel', (event, token) => {
    const signal = searches.get(token);
    if (signal) signal.cancelled = true;
    return { ok: true };
  });

  handle('fs:exists', async (event, target) => {
    try {
      await fsp.access(target);
      return { ok: true, exists: true };
    } catch {
      return { ok: true, exists: false };
    }
  });

  /* --- writing -------------------------------------------------------- */
  handle('ops:newFolder', (e, parent, name) => ops.createFolder(parent, name));
  handle('ops:newFile', (e, parent, name, contents) => ops.createFile(parent, name, contents));
  handle('ops:rename', (e, from, name) => ops.rename(from, name));
  handle('ops:trash', (e, paths) => ops.trash(paths));
  handle('ops:delete', (e, paths) => ops.deletePermanently(paths));
  handle('ops:compress', (e, paths, dest) => ops.compress(paths, dest));
  handle('ops:shortcut', (e, target, dest) => ops.createShortcut(target, dest));
  handle('ops:extract', (e, archive, dest) => ops.extract(archive, dest));

  /** In-flight transfers, so the progress dialog's Cancel button can reach them. */
  const transfers = new Map();
  handle('ops:transfer', async (event, mode, sources, dest, token) => {
    const signal = { cancelled: false, abortController: new AbortController() };
    transfers.set(token, signal);
    const send = (p) => event.sender.isDestroyed() || event.sender.send('ops:transfer:progress', { token, ...p });
    try {
      return await ops.transfer(mode, sources, dest, send, signal);
    } finally {
      transfers.delete(token);
    }
  });
  handle('ops:transfer:cancel', (e, token) => {
    const signal = transfers.get(token);
    if (signal) {
      signal.cancelled = true;
      signal.abortController.abort();
    }
    return { ok: true };
  });

  /* --- sidebar & shell ------------------------------------------------ */
  handle('places:sidebar', async () => ({ ok: true, model: await places.sidebarModel() }));
  handle('places:drives', async () => ({ ok: true, drives: await places.drives() }));
  handle('shell:open', (e, target) => shellService.openPath(target));
  handle('shell:reveal', (e, target) => shellService.revealInOS(target));
  handle('shell:thumbnail', async (e, target, size) => ({ ok: true, thumb: await shellService.thumbnail(target, size) }));
  handle('shell:recents', async (e, limit) => ({ ok: true, entries: await shellService.recentFiles(limit) }));
  handle('shell:favorites', async () => ({ ok: true, entries: await shellService.favoriteFiles() }));
  handle('shell:copyText', (e, text) => shellService.copyTextToClipboard(text));
  handle('clipboard:write', (e, paths, cut) => ({ ok: true, state: shellService.writeClipboard(paths, cut) }));
  handle('clipboard:read', () => ({ ok: true, state: shellService.readClipboard() }));
  handle('shell:openWithList', async (e, target) => ({ ok: true, apps: await shellService.openWithCandidates(target) }));
  handle('shell:openWith', (e, target, app) => shellService.openWith(target, app));

  /**
   * Native drag-out. `startDrag` hands the OS a real file promise, so dropping
   * onto Mail, Slack or a Finder window moves actual files — the single feature
   * that decides whether this can replace Finder day to day.
   */
  ipcMain.on('shell:startDrag', async (event, paths) => {
    if (!paths?.length) return;
    // The drag image must be a real icon or macOS refuses the drag outright.
    let dragIcon;
    try {
      dragIcon = await nativeImage.createThumbnailFromPath(paths[0], { width: 64, height: 64 });
    } catch {
      dragIcon = nativeImage.createEmpty();
    }
    if (dragIcon.isEmpty()) {
      dragIcon = nativeImage.createFromPath(path.join(ROOT, 'assets', 'icons', 'files', 'generic.png'));
    }
    try {
      event.sender.startDrag({ files: paths, file: paths[0], icon: dragIcon });
    } catch (err) {
      console.warn('[drag] refused:', err.message);
    }
  });

  /* --- macOS system integration --------------------------------------- */
  handle('macos:status', async () => {
    const folders = await macos.folderHandlerStatus();
    return {
      ok: true,
      bundlePath: app.getPath('exe').replace(/\/Contents\/MacOS\/.*$/, ''),
      // macOS reserves `public.folder` for Finder; see macos.js for the evidence.
      canReplaceFinder: folders.canBeDefault,
      listedInOpenWith: folders.listedInOpenWith,
      fullDiskAccess: await macos.hasFullDiskAccess(),
      openAtLogin: macos.getOpenAtLogin(),
      globalHotkey: store.get().globalHotkey || '',
      packaged: app.isPackaged,
    };
  });

  handle('macos:installCLI', () => macos.installCLI(app.getPath('exe').replace(/\/Contents\/MacOS\/.*$/, '')));
  handle('macos:installQuickAction', () => macos.installQuickAction(app.getPath('exe').replace(/\/Contents\/MacOS\/.*$/, '')));
  handle('macos:setOpenAtLogin', (e, enabled) => macos.setOpenAtLogin(enabled));
  handle('macos:openFullDiskAccess', () => macos.openFullDiskAccessSettings());
  handle('macos:openLoginItems', () => macos.openLoginItemsSettings());
  handle('macos:setHotkey', (e, accelerator) => {
    store.set({ globalHotkey: accelerator || '' });
    return macos.setGlobalHotkey(accelerator, () => focusOrCreateWindow());
  });

  /* --- settings ------------------------------------------------------- */
  handle('settings:get', () => ({ ok: true, settings: store.get() }));
  handle('settings:set', (e, patch) => ({ ok: true, settings: store.set(patch) }));
  handle('settings:favorite', (e, target) => ({ ok: true, favorites: store.toggleFavorite(target) }));
  handle('settings:pin', (e, item) => ({ ok: true, pinned: store.togglePinned(item) }));

  /* --- watching ------------------------------------------------------- */
  handle('watch:start', (event, key, dir) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return { ok: false };
    const scoped = `${win.id}:${key}`;
    if (!watchKeysByWindow.has(win.id)) watchKeysByWindow.set(win.id, new Set());
    watchKeysByWindow.get(win.id).add(scoped);
    const started = watcher.watch(scoped, dir, () => {
      if (!event.sender.isDestroyed()) event.sender.send('watch:changed', { key, dir });
    });
    return { ok: started };
  });
  handle('watch:stop', (event, key) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) {
      const scoped = `${win.id}:${key}`;
      watcher.unwatch(scoped);
      watchKeysByWindow.get(win.id)?.delete(scoped);
    }
    return { ok: true };
  });

  /* --- window chrome -------------------------------------------------- */
  const senderWindow = (event) => BrowserWindow.fromWebContents(event.sender);

  handle('window:minimize', (e) => (senderWindow(e)?.minimize(), { ok: true }));
  handle('window:toggleMaximize', (e) => {
    const win = senderWindow(e);
    if (!win) return { ok: false };
    win.isMaximized() ? win.unmaximize() : win.maximize();
    return { ok: true, maximized: win.isMaximized() };
  });
  handle('window:toggleFullScreen', (e) => {
    const win = senderWindow(e);
    if (!win) return { ok: false };
    win.setFullScreen(!win.isFullScreen());
    return { ok: true, fullScreen: win.isFullScreen() };
  });
  handle('window:close', (e) => (senderWindow(e)?.close(), { ok: true }));
  handle('window:isMaximized', (e) => ({ ok: true, maximized: !!senderWindow(e)?.isMaximized() }));
  handle('window:new', (e, startPath) => (createWindow(startPath), { ok: true }));

  /**
   * Text editing for a focused input. The native Edit menu's shortcuts are
   * file commands; when the user is typing in the address bar, search box or a
   * rename field, the renderer sends them back here as plain text edits.
   */
  const EDITS = new Set(['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'delete']);
  handle('window:edit', (e, command) => {
    if (!EDITS.has(command)) return { ok: false };
    e.sender[command]();
    return { ok: true };
  });

  /* --- application ---------------------------------------------------- */
  handle('app:checkUpdates', () => checkForUpdates());
  handle('app:openExternal', async (e, url) => {
    if (!EXTERNAL_ALLOWED.test(String(url))) return { ok: false, error: 'That link isn’t allowed.' };
    await shell.openExternal(url);
    return { ok: true };
  });
  handle('app:moveToApplications', () => {
    // Relaunches from /Applications on success; returns false if declined or failed.
    try {
      return { ok: app.moveToApplicationsFolder() };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  /* --- dialogs -------------------------------------------------------- */
  handle('dialog:message', async (event, opts) => {
    const win = senderWindow(event);
    const result = await dialog.showMessageBox(win, {
      type: opts.type || 'none',
      buttons: opts.buttons || ['OK'],
      defaultId: opts.defaultId ?? 0,
      cancelId: opts.cancelId ?? (opts.buttons ? opts.buttons.length - 1 : 0),
      title: opts.title || 'File Explorer',
      message: opts.message || '',
      detail: opts.detail,
      noLink: true,
    });
    return { ok: true, response: result.response };
  });

  handle('dialog:pickFolder', async (event, defaultPath) => {
    const result = await dialog.showOpenDialog(senderWindow(event), {
      properties: ['openDirectory', 'createDirectory'],
      defaultPath,
    });
    return { ok: !result.canceled, path: result.filePaths[0] };
  });
}

/* ------------------------------------------------------------- app lifecycle */

// Development: a separate profile, so a source checkout can run beside the
// installed app without the single-instance lock handing off to it.
if (!app.isPackaged && process.env.FILE_EXPLORER_PROFILE) {
  app.setPath('userData', path.resolve(process.env.FILE_EXPLORER_PROFILE));
}

// A second `open` of the app should focus the existing window, not spawn a rival.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  /**
   * Paths the OS handed us before a window existed. macOS delivers
   * "Open With → File Explorer", Dock drops and `fileexplorer://` URLs through
   * events that can fire before `whenReady`, so they queue here.
   */
  const pendingOpens = [];

  // fileexplorer:// from other apps, scripts, or a browser link.
  app.on('open-url', (event, url) => {
    event.preventDefault();
    const target = macos.pathFromURL(url);
    if (!target) return;
    if (app.isReady() && windows.size) openInExistingOrNew(target);
    else pendingOpens.push(target);
  });

  app.on('second-instance', async (event, argv) => {
    const target = await locationFromArgv(argv);
    if (target) openInExistingOrNew(target);
    else focusOrCreateWindow();
  });

  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    if (app.isReady() && windows.size) openInExistingOrNew(filePath);
    else pendingOpens.push(filePath);
  });

  app.whenReady().then(async () => {
    await store.load();
    // Extracted cloud-provider icons live alongside the settings file.
    setIconCacheDir(path.join(app.getPath('userData'), 'cloud-icons'));
    TIER = await backdropTier();

    const theme = store.get().theme;
    nativeTheme.themeSource = theme === 'system' ? 'system' : theme;

    registerIpc();
    buildAppMenu();

    if (IS_MAC) {
      macos.registerProtocol();
      refreshDockMenu();
      // The global hotkey is opt-in; claiming a system-wide chord uninvited
      // would collide with whatever the user already has bound.
      const hotkey = store.get().globalHotkey;
      if (hotkey) macos.setGlobalHotkey(hotkey, () => focusOrCreateWindow());
    }

    nativeTheme.on('updated', () => {
      for (const win of windows) {
        if (!win.isDestroyed()) win.webContents.send('theme:changed', { dark: nativeTheme.shouldUseDarkColors });
      }
    });

    const startArg = process.argv.slice(1).find((a) => a.startsWith('/') && !a.startsWith('--'));
    createWindow(startArg || pendingOpens.shift() || null);
    for (const queued of pendingOpens.splice(0)) openInExistingOrNew(queued);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  watcher.unwatchAll();
  if (!IS_MAC) app.quit();
});

/**
 * Electron doesn't await async 'before-quit' listeners, so a settings change in
 * the last moments before quitting was lost. Hold the quit until it is on disk.
 */
let quitFlushed = false;
app.on('before-quit', (event) => {
  watcher.unwatchAll();
  macos.releaseHotkeys();
  if (quitFlushed) return;
  event.preventDefault();
  store.flush().finally(() => {
    quitFlushed = true;
    app.quit();
  });
});

/**
 * A minimal native menu.
 *
 * macOS needs one for Cmd+C/V/Q and the app menu to work at all. Every entry
 * that maps onto an Explorer command sends it to the renderer, which owns the
 * actual behaviour, so the menu and the ribbon can't drift apart.
 */
function buildAppMenu() {
  const send = (command) => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) win.webContents.send('menu:command', command);
  };

  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [
    ...(IS_MAC
      ? [{
          label: 'File Explorer',
          submenu: [
            { label: 'About File Explorer', click: () => send('about') },
            { label: 'Check for Updates…', click: () => send('check-updates') },
            { type: 'separator' },
            { label: 'Set Up File Explorer…', click: () => send('setup') },
            { label: 'Options…', accelerator: 'Cmd+,', click: () => send('options') },
            { type: 'separator' },
            { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        }]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Window', accelerator: 'CmdOrCtrl+N', click: () => createWindow() },
        { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => send('new-tab') },
        { label: 'New Folder', accelerator: 'CmdOrCtrl+Shift+N', click: () => send('new-folder') },
        { type: 'separator' },
        { label: 'Open', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
        { label: 'Extract All…', click: () => send('extract') },
        { label: 'Properties', accelerator: IS_MAC ? 'Cmd+I' : 'Alt+Return', click: () => send('properties') },
        { type: 'separator' },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => send('close-tab') },
        IS_MAC ? { role: 'close', label: 'Close Window', accelerator: 'Cmd+Shift+W' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => send('undo') },
        { label: 'Redo', accelerator: IS_MAC ? 'Cmd+Shift+Z' : 'Ctrl+Y', click: () => send('redo') },
        { type: 'separator' },
        { label: 'Cut', accelerator: 'CmdOrCtrl+X', click: () => send('cut') },
        { label: 'Copy', accelerator: 'CmdOrCtrl+C', click: () => send('copy') },
        { label: 'Paste', accelerator: 'CmdOrCtrl+V', click: () => send('paste') },
        { type: 'separator' },
        { label: 'Select All', accelerator: 'CmdOrCtrl+A', click: () => send('select-all') },
        { label: 'Invert Selection', click: () => send('invert-selection') },
        { type: 'separator' },
        { label: 'Rename', accelerator: 'F2', click: () => send('rename') },
        { label: 'Delete', accelerator: IS_MAC ? 'Cmd+Backspace' : 'Delete', click: () => send('delete') },
        { label: 'Find', accelerator: 'CmdOrCtrl+F', click: () => send('search') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Extra large icons', accelerator: 'CmdOrCtrl+Shift+1', click: () => send('view:icons-xlarge') },
        { label: 'Large icons', accelerator: 'CmdOrCtrl+Shift+2', click: () => send('view:icons-large') },
        { label: 'Medium icons', accelerator: 'CmdOrCtrl+Shift+3', click: () => send('view:icons-medium') },
        { label: 'Small icons', accelerator: 'CmdOrCtrl+Shift+4', click: () => send('view:icons-small') },
        { label: 'List', accelerator: 'CmdOrCtrl+Shift+5', click: () => send('view:list') },
        { label: 'Details', accelerator: 'CmdOrCtrl+Shift+6', click: () => send('view:details') },
        { label: 'Tiles', accelerator: 'CmdOrCtrl+Shift+7', click: () => send('view:tiles') },
        { type: 'separator' },
        { label: 'Navigation pane', click: () => send('toggle:nav') },
        { label: 'Details pane', accelerator: 'CmdOrCtrl+Shift+P', click: () => send('toggle:details') },
        { label: 'Preview pane', accelerator: 'Alt+P', click: () => send('toggle:preview') },
        { type: 'separator' },
        { label: 'Show hidden items', accelerator: 'CmdOrCtrl+Shift+.', click: () => send('toggle:hidden') },
        { label: 'File name extensions', click: () => send('toggle:extensions') },
        { type: 'separator' },
        { label: 'Liquid Glass', click: () => send('toggle:glass') },
        { label: 'Refresh', accelerator: 'CmdOrCtrl+R', click: () => send('refresh') },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        // Developer tools only in a source checkout, not in the shipped app.
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }]),
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
      ],
    },
    {
      label: 'Go',
      submenu: [
        { label: 'Back', accelerator: IS_MAC ? 'Cmd+[' : 'Alt+Left', click: () => send('back') },
        { label: 'Forward', accelerator: IS_MAC ? 'Cmd+]' : 'Alt+Right', click: () => send('forward') },
        { label: 'Up', accelerator: 'Alt+Up', click: () => send('up') },
        { type: 'separator' },
        { label: 'Home', accelerator: 'CmdOrCtrl+Shift+H', click: () => send('go:home') },
        { label: 'This PC', click: () => send('go:thispc') },
        { label: 'Address bar', accelerator: 'CmdOrCtrl+L', click: () => send('focus:address') },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'File Explorer Help', click: () => shell.openExternal(`${RELEASE.repo}#readme`) },
        { label: 'Keyboard Shortcuts', click: () => send('shortcuts') },
        { label: 'Release Notes', click: () => shell.openExternal(`${RELEASE.repo}/releases`) },
        { type: 'separator' },
        { label: 'Report an Issue…', click: () => shell.openExternal(`${RELEASE.repo}/issues/new`) },
        ...(IS_MAC ? [] : [{ type: 'separator' }, { label: 'Check for Updates…', click: () => send('check-updates') }, { label: 'About File Explorer', click: () => send('about') }]),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
