/**
 * Application state: tabs, per-tab navigation history, selection, settings.
 *
 * A tiny observable store rather than a framework. Views subscribe to the
 * channels they care about ('tab', 'entries', 'selection', 'settings') so a
 * selection change doesn't re-render the sidebar.
 */

import { basename } from './util.js';

/** Virtual locations that aren't real directories. */
export const HOME_PATH = 'explorer://home';
export const THIS_PC_PATH = 'explorer://thispc';
export const isVirtual = (p) => typeof p === 'string' && p.startsWith('explorer://');

let tabSeq = 0;

/**
 * @typedef {object} Tab
 * @property {string} id
 * @property {string} path            current location
 * @property {string[]} history
 * @property {number} historyIndex
 * @property {import('./types').Entry[]} entries
 * @property {Set<string>} selection  selected paths
 * @property {string|null} anchor     shift-select anchor
 * @property {string|null} focused    keyboard focus
 * @property {string} error
 * @property {boolean} loading
 * @property {string} query           active search text
 * @property {boolean} searching
 * @property {number} scrollTop
 */

function makeTab(path) {
  return {
    id: `tab${++tabSeq}`,
    path,
    history: [path],
    historyIndex: 0,
    entries: [],
    selection: new Set(),
    anchor: null,
    focused: null,
    error: '',
    errorCode: '',     // errno behind `error`, so the view can offer a remedy
    loading: false,
    loaded: false,
    loadedPath: null,
    query: '',
    searching: false,
    searchBusy: false,
    scrollTop: 0,
    homeTab: 'recent',   // Home page's Recent/Favorites/Shared pill
  };
}

class Store {
  constructor() {
    /** @type {Tab[]} */
    this.tabs = [];
    this.activeTabId = null;
    this.settings = {};
    this.env = {};
    this.sidebarModel = null;
    /**
     * Friendly labels for locations whose real directory name is machine-made —
     * `~/Library/CloudStorage/GoogleDrive-me@gmail.com` should read as
     * "Google Drive" in the tab, the breadcrumb and the details pane.
     * @type {Map<string, {label: string, icon?: string}>}
     */
    this.displayNames = new Map();
    this.clipboard = { paths: [], cut: false };
    this.listeners = new Map();
  }

  /* ------------------------------------------------------------ events */

  on(channel, fn) {
    if (!this.listeners.has(channel)) this.listeners.set(channel, new Set());
    this.listeners.get(channel).add(fn);
    return () => this.listeners.get(channel)?.delete(fn);
  }

  emit(channel, payload) {
    for (const fn of this.listeners.get(channel) || []) {
      try {
        fn(payload);
      } catch (err) {
        // A broken subscriber must not stop the others from updating.
        console.error(`[store] listener for "${channel}" threw`, err);
      }
    }
  }

  /* -------------------------------------------------------------- tabs */

  get activeTab() {
    return this.tabs.find((t) => t.id === this.activeTabId) || this.tabs[0];
  }

  addTab(path = HOME_PATH, { activate = true } = {}) {
    const tab = makeTab(path);
    this.tabs.push(tab);
    if (activate) this.activeTabId = tab.id;
    this.emit('tabs', this.tabs);
    if (activate) this.emit('tab', tab);
    return tab;
  }

  closeTab(id) {
    const index = this.tabs.findIndex((t) => t.id === id);
    if (index < 0) return;
    // Never leave the window tabless: the last tab resets to Home instead.
    if (this.tabs.length === 1) {
      const only = this.tabs[0];
      only.path = HOME_PATH;
      only.history = [HOME_PATH];
      only.historyIndex = 0;
      only.entries = [];
      only.selection.clear();
      only.anchor = null;
      only.focused = null;
      only.error = '';
      only.errorCode = '';
      only.loading = false;
      only.loaded = false;
      only.loadedPath = null;
      only.query = '';
      only.searching = false;
      only.searchBusy = false;
      only.scrollTop = 0;
      this.emit('tab-reset', only);
      this.emit('tab', only);
      this.emit('tabs', this.tabs);
      return;
    }
    const [closed] = this.tabs.splice(index, 1);
    this.emit('tab-closed', closed);
    if (this.activeTabId === id) {
      const next = this.tabs[Math.min(index, this.tabs.length - 1)];
      this.activeTabId = next.id;
      this.emit('tab', next);
    }
    this.emit('tabs', this.tabs);
  }

  activateTab(id) {
    if (this.activeTabId === id) return;
    this.activeTabId = id;
    this.emit('tabs', this.tabs);
    this.emit('tab', this.activeTab);
  }

  /** Reorder after a tab drag. */
  moveTab(from, to) {
    if (from === to || from < 0 || to < 0) return;
    const [tab] = this.tabs.splice(from, 1);
    this.tabs.splice(to, 0, tab);
    this.emit('tabs', this.tabs);
  }

  /* -------------------------------------------------------- navigation */

  /**
   * Push a new location onto a tab's history, truncating anything ahead of the
   * cursor — standard back/forward semantics.
   */
  pushHistory(tab, path) {
    if (tab.history[tab.historyIndex] === path) return;
    tab.history = tab.history.slice(0, tab.historyIndex + 1);
    tab.history.push(path);
    tab.historyIndex = tab.history.length - 1;
    // Keep history bounded; 60 entries is far more than anyone walks back.
    if (tab.history.length > 60) {
      tab.history.shift();
      tab.historyIndex--;
    }
  }

  canGoBack(tab = this.activeTab) {
    return !!tab && tab.historyIndex > 0;
  }

  canGoForward(tab = this.activeTab) {
    return !!tab && tab.historyIndex < tab.history.length - 1;
  }

  /* --------------------------------------------------------- selection */

  setSelection(tab, paths, { anchor, focused } = {}) {
    tab.selection = new Set(paths);
    if (anchor !== undefined) tab.anchor = anchor;
    if (focused !== undefined) tab.focused = focused;
    this.emit('selection', tab);
  }

  toggleSelection(tab, path) {
    tab.selection.has(path) ? tab.selection.delete(path) : tab.selection.add(path);
    tab.anchor = path;
    tab.focused = path;
    this.emit('selection', tab);
  }

  clearSelection(tab) {
    if (!tab.selection.size && !tab.focused) return;
    tab.selection.clear();
    tab.focused = null;
    tab.anchor = null;
    this.emit('selection', tab);
  }

  /** The Entry objects behind the current selection, in display order. */
  selectedEntries(tab = this.activeTab) {
    if (!tab) return [];
    return tab.entries.filter((e) => tab.selection.has(e.path));
  }

  /* ---------------------------------------------------------- settings */

  updateSettings(patch) {
    this.settings = { ...this.settings, ...patch };
    this.emit('settings', this.settings);
    return this.settings;
  }
}

export const store = new Store();

/** Display name for a location, including the virtual and cloud ones. */
export function displayName(path, env = store.env) {
  if (path === HOME_PATH) return 'Home';
  if (path === THIS_PC_PATH) return 'This PC';
  const override = store.displayNames.get(path);
  if (override) return override.label;
  if (path === '/') return env.platform === 'darwin' ? 'Macintosh HD' : 'File System';
  if (env.home && path === env.home) return env.userName || 'Home folder';
  return basename(path);
}

/**
 * The registered root that `path` sits under, if any — used to collapse
 * `~/Library/CloudStorage/GoogleDrive-me@gmail.com/Reports` down to
 * `Google Drive › Reports` in the breadcrumb.
 * @returns {{path: string, label: string, icon?: string} | null}
 */
export function rootFor(path) {
  let best = null;
  for (const [root, meta] of store.displayNames) {
    if (path === root || path.startsWith(root + '/')) {
      if (!best || root.length > best.path.length) best = { path: root, ...meta };
    }
  }
  return best;
}

/**
 * Native macOS windows use the system buttons. Other hosts can choose the
 * rendered layout, with the platform deciding the default.
 */
export function windowButtonStyle(s = store.settings, env = store.env) {
  if (env.nativeWindowButtons) return 'native';
  if (s.windowButtons === 'mac' || s.windowButtons === 'windows') return s.windowButtons;
  return env.platform === 'darwin' ? 'mac' : 'windows';
}
