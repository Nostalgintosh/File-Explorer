/**
 * The one bridge between renderer and main.
 *
 * Nothing here exposes a raw Node primitive: every method is a named, typed
 * operation, so the renderer can never be talked into reading an arbitrary
 * path by injected content.
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron';

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

/** Subscribe helper that returns its own unsubscribe. */
function on(channel, handler) {
  const wrapped = (_event, payload) => handler(payload);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

let tokenSeq = 0;
const nextToken = () => `t${Date.now().toString(36)}${(tokenSeq++).toString(36)}`;

contextBridge.exposeInMainWorld('explorer', {
  /* environment */
  env: () => invoke('env:info'),

  /* reading */
  readDir: (dir, opts) => invoke('fs:read', dir, opts),
  stat: (target) => invoke('fs:stat', target),
  childCount: (target) => invoke('fs:childCount', target),
  diskSpace: (target) => invoke('fs:diskSpace', target),
  linkTarget: (target) => invoke('fs:linkTarget', target),
  textPreview: (target, max) => invoke('fs:textPreview', target, max),
  exists: (target) => invoke('fs:exists', target),

  /**
   * Recursive folder size, streaming progress.
   * @returns {{ promise: Promise<any>, cancel: () => void }}
   */
  folderSize(target, onProgress) {
    const token = nextToken();
    const off = on('fs:folderSize:progress', (p) => p.token === token && onProgress?.(p));
    const promise = invoke('fs:folderSize', target, token).finally(off);
    return {
      promise,
      cancel: () => {
        off();
        invoke('fs:folderSize:cancel', token).catch(() => {});
      },
    };
  },

  /** Streaming recursive search. */
  search(root, query, onResults) {
    const token = nextToken();
    const off = on('fs:search:results', (p) => p.token === token && onResults?.(p.entries));
    const promise = invoke('fs:search', root, query, token).finally(off);
    return {
      promise,
      cancel: () => {
        off();
        invoke('fs:search:cancel', token).catch(() => {});
      },
    };
  },

  /* writing */
  newFolder: (parent, name) => invoke('ops:newFolder', parent, name),
  newFile: (parent, name, contents) => invoke('ops:newFile', parent, name, contents),
  rename: (from, name) => invoke('ops:rename', from, name),
  trash: (paths) => invoke('ops:trash', paths),
  deletePermanently: (paths) => invoke('ops:delete', paths),
  compress: (paths, dest) => invoke('ops:compress', paths, dest),
  createShortcut: (target, dest) => invoke('ops:shortcut', target, dest),
  extract: (archive, dest) => invoke('ops:extract', archive, dest),

  /** Copy or move with live progress and a working Cancel. */
  transfer(mode, sources, dest, onProgress) {
    const token = nextToken();
    const off = on('ops:transfer:progress', (p) => p.token === token && onProgress?.(p));
    const promise = invoke('ops:transfer', mode, sources, dest, token).finally(off);
    return { promise, cancel: () => invoke('ops:transfer:cancel', token) };
  },

  /* sidebar & shell */
  sidebar: () => invoke('places:sidebar'),
  drives: () => invoke('places:drives'),
  open: (target) => invoke('shell:open', target),
  reveal: (target) => invoke('shell:reveal', target),
  thumbnail: (target, size) => invoke('shell:thumbnail', target, size),
  recents: (limit) => invoke('shell:recents', limit),
  favorites: () => invoke('shell:favorites'),
  copyText: (text) => invoke('shell:copyText', text),
  clipboardWrite: (paths, cut) => invoke('clipboard:write', paths, cut),
  clipboardRead: () => invoke('clipboard:read'),
  openWithList: (target) => invoke('shell:openWithList', target),
  openWith: (target, app) => invoke('shell:openWith', target, app),

  /**
   * Hand a selection to the OS drag service. Fire-and-forget: once the OS takes
   * over, the drag is no longer ours to observe.
   */
  startDrag: (paths) => ipcRenderer.send('shell:startDrag', paths),

  /* macOS system integration */
  macos: {
    status: () => invoke('macos:status'),
    installCLI: () => invoke('macos:installCLI'),
    installQuickAction: () => invoke('macos:installQuickAction'),
    setOpenAtLogin: (enabled) => invoke('macos:setOpenAtLogin', enabled),
    openFullDiskAccess: () => invoke('macos:openFullDiskAccess'),
    openLoginItems: () => invoke('macos:openLoginItems'),
    setHotkey: (accelerator) => invoke('macos:setHotkey', accelerator),
  },

  /* settings */
  getSettings: () => invoke('settings:get'),
  setSettings: (patch) => invoke('settings:set', patch),
  toggleFavorite: (target) => invoke('settings:favorite', target),
  togglePinned: (item) => invoke('settings:pin', item),

  /* watching */
  watch: (key, dir) => invoke('watch:start', key, dir),
  unwatch: (key) => invoke('watch:stop', key),
  onWatchChanged: (handler) => on('watch:changed', handler),

  /* window */
  window: {
    minimize: () => invoke('window:minimize'),
    toggleMaximize: () => invoke('window:toggleMaximize'),
    toggleFullScreen: () => invoke('window:toggleFullScreen'),
    close: () => invoke('window:close'),
    isMaximized: () => invoke('window:isMaximized'),
    newWindow: (startPath) => invoke('window:new', startPath),
    /** Plain text editing in the focused field: undo, redo, cut, copy, paste, selectAll, delete. */
    edit: (command) => invoke('window:edit', command),
    onState: (handler) => on('window:state', handler),
    onFocus: (handler) => on('window:focus', handler),
  },

  /* application */
  app: {
    checkUpdates: () => invoke('app:checkUpdates'),
    openExternal: (url) => invoke('app:openExternal', url),
    moveToApplications: () => invoke('app:moveToApplications'),
  },

  /* dialogs */
  messageBox: (opts) => invoke('dialog:message', opts),
  pickFolder: (defaultPath) => invoke('dialog:pickFolder', defaultPath),

  /* events */
  onMenuCommand: (handler) => on('menu:command', handler),
  onThemeChanged: (handler) => on('theme:changed', handler),

  /**
   * Real filesystem path for a dropped File object. Chromium stopped exposing
   * `File.path` in Electron 32; `webUtils` is the supported replacement.
   */
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return null;
    }
  },
});
