/**
 * Application controller.
 *
 * Owns navigation, the command set, keyboard shortcuts and the wiring between
 * every view. Views render from the store; everything that mutates state goes
 * through an action defined here, so behaviour has exactly one home.
 */

import { $, el, debounce, basename, dirname, joinPath, pluralItems } from './util.js';
import { store, HOME_PATH, THIS_PC_PATH, isVirtual, windowButtonStyle } from './state.js';
import { Chrome } from './chrome.js';
import { Sidebar } from './sidebar.js';
import { FileView } from './fileview.js';
import { HomeView } from './home.js';
import { DetailsPane, PreviewPane } from './panes.js';
import { openMenu, isMenuOpen } from './menu.js';
import { showDialog, confirmDialog, promptDialog, toast, transferDialog } from './dialog.js';
import * as menudefs from './menudefs.js';
import * as quicklook from './quicklook.js';
import * as setup from './setup.js';
import { kindOf, packIcon } from './fileicons.js';
import { formatSize, formatDate, formatBytes } from './util.js';

class App {
  constructor() {
    this.nodes = {
      root: document.documentElement,
      titlebar: $('#titlebar'),
      tabstrip: $('#tabstrip'),
      trafficLights: $('#traffic-lights'),
      windowControls: $('#window-controls'),
      navbar: $('#navbar'),
      commandbar: $('#commandbar'),
      workspace: $('#workspace'),
      sidebar: $('#sidebar'),
      content: $('#content'),
      detailsPane: $('#details-pane'),
      previewPane: $('#preview-pane'),
      statusbar: $('#statusbar'),
      navSplitter: $('#splitter-nav'),
      detailsSplitter: $('#splitter-details'),
      previewSplitter: $('#splitter-preview'),
    };

    /** Undo stack for reversible operations (rename, move, create). */
    this.undoStack = [];
    /** Per-tab cancel handles for running recursive searches. */
    this.searchJobs = new Map();
    this.loadSeq = 0;
  }

  /* ============================================================== startup */

  async start() {
    const [env, settings, sidebar] = await Promise.all([
      window.explorer.env(),
      window.explorer.getSettings(),
      window.explorer.sidebar(),
    ]);

    store.env = env;
    store.settings = settings.settings;
    store.sidebarModel = sidebar.model;
    this.registerDisplayNames();

    this.applyEnvironment();
    this.applySettings();

    this.chrome = new Chrome(this.nodes, this.chromeHandlers());
    this.sidebar = new Sidebar(this.nodes.sidebar, this.sidebarHandlers());
    this.fileView = new FileView(this.nodes.content, this.fileViewHandlers());
    this.homeView = new HomeView(this.nodes.content, this.homeHandlers());
    this.detailsPane = new DetailsPane(this.nodes.detailsPane);
    this.previewPane = new PreviewPane(this.nodes.previewPane);

    this.subscribe();
    this.bindGlobalKeys();
    this.bindSplitters();
    this.bindGlassPointer();
    this.bindMainEvents();

    // Open the location the user asked for, or their configured start page.
    const params = new URLSearchParams(location.search);
    const requested = params.get('path');
    const start = requested
      || (store.settings.launchTo === 'thispc' ? THIS_PC_PATH
        : store.settings.launchTo === 'custom' && store.settings.customLaunchPath ? store.settings.customLaunchPath
          : HOME_PATH);

    store.addTab(start);
    await this.navigate(start, { replace: true });

    // Pick up paths copied in Finder before the app opened, so Paste isn't
    // needlessly disabled until something is copied inside this window.
    await this.syncClipboard();

    this.chrome.renderTabs();
    this.sidebar.render();
    document.body.dataset.ready = 'true';

    this.firstLaunch();
  }

  /**
   * Run once per install: offer to move a copy launched straight off the disk
   * image into Applications, then a short welcome for a first-time user.
   */
  async firstLaunch() {
    const env = store.env;
    if (env.runningFromDiskImage && window.explorer.app?.moveToApplications) {
      const move = await confirmDialog({
        title: 'Move to Applications?',
        message: 'File Explorer is running from the disk image. Move it to your Applications folder so it keeps working after you eject the disk image?',
        confirmLabel: 'Move to Applications',
        cancelLabel: 'Not now',
      });
      if (move) {
        const result = await window.explorer.app.moveToApplications();
        if (!result.ok) toast({ kind: 'error', title: 'Couldn’t move File Explorer', message: result.error || 'Drag it into Applications yourself.' });
        return; // On success the app relaunches from Applications.
      }
    }
    if (!env.firstRun || env.web) return;
    await this.setSettings({ welcomed: true });
    const isMac = env.platform === 'darwin';
    const result = await showDialog({
      title: 'Welcome to File Explorer',
      message: 'Windows 11’s File Explorer, rebuilt for your Mac with a Liquid Glass finish.',
      detail: [
        'A few things to try:',
        '•  Right-click anywhere for Explorer’s menus',
        `•  Space previews a file; ${isMac ? '⌘' : 'Ctrl+'}T opens a tab`,
        '•  The ⋯ menu has view options, shortcuts and About',
        isMac ? '\nSet Up File Explorer adds it to Finder’s right-click menu, installs the `explorer` command, and more.' : '',
      ].join('\n'),
      buttons: [
        ...(isMac ? [{ label: 'Set Up File Explorer…', value: 'setup', primary: true }] : []),
        { label: 'Get started', value: 'ok', primary: !isMac, cancel: true },
      ],
    });
    if (result.value === 'setup') setup.open();
  }

  /**
   * Teach the UI the friendly names for cloud roots, so the tab strip,
   * breadcrumb, search placeholder and details pane all say "Google Drive"
   * rather than "GoogleDrive-me@gmail.com".
   */
  registerDisplayNames() {
    store.displayNames.clear();
    // macOS calls it `.Trash`, we call it the Recycle Bin; say so everywhere the
    // path is shown, including the permission error when it can't be read.
    if (store.sidebarModel?.trash) {
      store.displayNames.set(store.sidebarModel.trash, { label: 'Recycle Bin', icon: null });
    }
    for (const place of store.sidebarModel?.cloud || []) {
      store.displayNames.set(place.path, {
        label: place.name,
        icon: place.icon ? 'file://' + place.icon.split('/').map(encodeURIComponent).join('/') : null,
        fallbackIcon: place.fallbackIcon,
      });
    }
  }

  applyEnvironment() {
    const root = this.nodes.root;
    root.dataset.tier = store.env.tier;
    root.dataset.platform = store.env.platform;
    // A frameless window has no OS title; set one for the taskbar/dock anyway.
    document.title = 'File Explorer';
  }

  applySettings() {
    const root = this.nodes.root;
    const s = store.settings;

    root.dataset.theme = s.theme === 'system' ? (store.env.dark ? 'dark' : 'light') : s.theme;
    root.dataset.glass = s.glass === false ? 'off' : 'on';
    root.dataset.glasslevel = s.glassLevel || 'balanced';
    root.dataset.compact = String(!!s.compact);
    root.dataset.nav = s.navPane === false ? 'hidden' : 'shown';
    root.dataset.detailspane = s.detailsPane ? 'shown' : 'hidden';
    root.dataset.previewpane = s.previewPane ? 'shown' : 'hidden';
    root.dataset.windowbuttons = windowButtonStyle();
    root.style.setProperty('--nav-width', `${s.navPaneWidth || 232}px`);
    root.style.setProperty('--details-width', `${s.detailsPaneWidth || 300}px`);
    if (s.accent) root.style.setProperty('--accent-base', s.accent);
  }

  /** Persist a settings patch and re-apply everything that depends on it. */
  async setSettings(patch) {
    store.updateSettings(patch);
    this.applySettings();
    await window.explorer.setSettings(patch);
  }

  /* =========================================================== reactivity */

  subscribe() {
    store.on('tabs', () => this.chrome.renderTabs());

    store.on('tab', async (tab) => {
      this.chrome.renderAddress();
      this.chrome.searchInput.value = tab.query || '';
      this.chrome.searchBox.dataset.filled = tab.query ? 'true' : 'false';
      this.chrome.setSearchBusy(!!tab.searchBusy);
      this.sidebar.render();
      if (tab.loaded && tab.loadedPath === tab.path) {
        store.emit('entries', tab);
        this.watch(tab);
        if (tab.path === HOME_PATH) this.homeView.refresh(tab);
      } else {
        await this.load(tab);
      }
    });

    store.on('entries', (tab) => {
      // A background read may finish after the user changes tabs. Cache that
      // result without repainting whichever tab is active now.
      if (tab && tab !== store.activeTab) return;
      this.renderContent();
      this.chrome.renderStatus();
      this.chrome.syncCommands();
      this.detailsPane.update();
      this.previewPane.update();
    });

    store.on('selection', () => {
      this.paintSelection();
      this.chrome.renderStatus();
      this.chrome.syncCommands();
      this.detailsPane.update();
      if (store.settings.previewPane) this.previewPane.update();
    });

    store.on('settings', () => {
      this.renderContent();
      this.chrome.renderStatus();
      this.chrome.syncCommands();
    });

    const stopTabWork = (tab) => {
      this.cancelSearch(tab);
      tab.loadToken = ++this.loadSeq;
      window.explorer.unwatch(tab.id);
    };
    store.on('tab-closed', stopTabWork);
    store.on('tab-reset', stopTabWork);
  }

  /** Repaint selection state without rebuilding rows. */
  paintSelection() {
    const tab = store.activeTab;
    if (!tab) return;
    for (const node of this.nodes.content.querySelectorAll('.item, .file-card')) {
      const selected = tab.selection.has(node.dataset.path);
      selected ? (node.dataset.selected = 'true') : delete node.dataset.selected;
      tab.focused === node.dataset.path ? (node.dataset.focused = 'true') : delete node.dataset.focused;
    }
  }

  /* =========================================================== navigation */

  /**
   * Go to `path` in the active tab.
   * @param {string} path
   * @param {{replace?:boolean, tab?:object}} opts
   */
  async navigate(path, opts = {}) {
    const tab = opts.tab || store.activeTab;
    if (!tab) return;

    if (!opts.replace) store.pushHistory(tab, path);
    tab.path = path;
    tab.query = '';
    tab.searching = false;
    tab.searchBusy = false;
    tab.scrollTop = 0;
    tab.selection.clear();
    tab.focused = null;
    this.cancelSearch(tab);
    tab.loaded = false;
    tab.loadedPath = null;

    this.chrome.renderTabs();
    this.chrome.renderAddress();
    this.sidebar.render();
    await this.load(tab);
  }

  /** Read the tab's current location and publish the result. */
  async load(tab, { force = false } = {}) {
    const requestedPath = tab.path;
    if (!force && tab.loading && tab.loadPath === requestedPath && tab.loadPromise) {
      return tab.loadPromise;
    }

    const token = ++this.loadSeq;
    tab.loadToken = token;
    tab.loadPath = requestedPath;

    const publish = () => {
      if (tab.loadToken !== token || tab.path !== requestedPath || !store.tabs.includes(tab)) return false;
      tab.loaded = true;
      tab.loadedPath = requestedPath;
      tab.loading = false;
      store.emit('entries', tab);
      this.watch(tab);
      return true;
    };

    if (isVirtual(requestedPath)) {
      tab.error = '';
      tab.errorCode = '';
      tab.entries = [];
      if (requestedPath === THIS_PC_PATH) await this.loadThisPC(tab);
      if (!publish()) return;
      if (requestedPath === HOME_PATH) this.homeView.refresh(tab);
      return;
    }

    tab.loading = true;
    const promise = window.explorer.readDir(requestedPath).then((result) => {
      if (tab.loadToken !== token || tab.path !== requestedPath || !store.tabs.includes(tab)) return;
      tab.error = result.error || '';
      tab.errorCode = result.code || '';
      tab.entries = result.entries || [];
      publish();
    }).finally(() => {
      if (tab.loadToken === token) {
        tab.loading = false;
        tab.loadPromise = null;
      }
    });
    tab.loadPromise = promise;
    return promise;
  }

  /** "This PC" is synthesised from the drive list rather than read from disk. */
  async loadThisPC(tab) {
    const result = await window.explorer.drives();
    tab.entries = (result.drives || []).map((drive) => ({
      name: drive.name,
      path: drive.path,
      isDir: true,
      isLink: false,
      hidden: false,
      size: 0,
      mtime: Date.now(),
      birthtime: Date.now(),
      atime: Date.now(),
      ext: '',
      drive,
    }));
  }

  /** Watch the current folder so external changes appear without a refresh. */
  watch(tab) {
    if (isVirtual(tab.path)) {
      window.explorer.unwatch(tab.id);
      return;
    }
    window.explorer.watch(tab.id, tab.path);
  }

  /** Swap between the Home page and the file list. */
  renderContent() {
    const tab = store.activeTab;
    if (!tab) return;

    if (tab.path === HOME_PATH) {
      this.fileView.scroller.remove();
      this.fileView.columnsHost.remove();
      this.homeView.show();
    } else {
      this.homeView.hide();
      if (!this.fileView.columnsHost.isConnected) {
        this.nodes.content.append(this.fileView.columnsHost, this.fileView.scroller);
      }
      this.fileView.render();
    }
  }

  async refresh() {
    const tab = store.activeTab;
    if (!tab) return;
    const selection = new Set(tab.selection);
    await this.load(tab, { force: true });
    if (tab !== store.activeTab) return;
    // Keep the selection across a refresh, dropping anything that vanished.
    const alive = tab.entries.filter((e) => selection.has(e.path)).map((e) => e.path);
    if (alive.length) store.setSelection(tab, alive);
  }

  back() {
    const tab = store.activeTab;
    if (!store.canGoBack(tab)) return;
    tab.historyIndex--;
    this.navigate(tab.history[tab.historyIndex], { replace: true });
  }

  forward() {
    const tab = store.activeTab;
    if (!store.canGoForward(tab)) return;
    tab.historyIndex++;
    this.navigate(tab.history[tab.historyIndex], { replace: true });
  }

  up() {
    const tab = store.activeTab;
    if (!tab || isVirtual(tab.path) || tab.path === '/') return;
    this.navigate(dirname(tab.path));
  }

  /** Open a file, or descend into a folder. */
  async activate(entry) {
    if (!entry) return;
    if (entry.isDir) return this.navigate(entry.path);

    const result = await window.explorer.open(entry.path);
    if (!result.ok) {
      toast({ kind: 'error', title: 'Couldn’t open this file', message: result.error });
    }
  }

  /** Resolve a typed path, accepting `~`, relative paths and env vars. */
  async navigatePath(input) {
    let path = input.trim();
    if (path === HOME_PATH || path === THIS_PC_PATH) return this.navigate(path);
    if (path === '~' || path.startsWith('~/')) path = joinPath(store.env.home, path.slice(1));
    if (path.startsWith('$HOME')) path = joinPath(store.env.home, path.slice(5));
    if (!path.startsWith('/') && !isVirtual(path)) {
      path = joinPath(store.activeTab.path, path);
    }
    // Collapse '.' and '..' so "../.." behaves the way a shell would.
    const parts = [];
    for (const segment of path.split('/')) {
      if (!segment || segment === '.') continue;
      if (segment === '..') parts.pop();
      else parts.push(segment);
    }
    path = '/' + parts.join('/');

    const check = await window.explorer.stat(path);
    if (!check.ok) {
      toast({ kind: 'error', title: 'Location not available', message: check.error });
      return;
    }
    this.navigate(check.entry.isDir ? path : dirname(path));
    if (!check.entry.isDir) {
      // Typing a file path opens it, as Explorer's address bar does.
      window.explorer.open(path);
    }
  }

  /* =============================================================== search */

  /**
   * Filter the current folder as you type; Enter escalates to a recursive walk.
   */
  async search(query, { deep = false } = {}) {
    const tab = store.activeTab;
    if (!tab) return;

    this.cancelSearch(tab);
    tab.query = query;

    if (!query) {
      tab.searching = false;
      tab.searchBusy = false;
      this.chrome.setSearchBusy(false);
      if (tab.path === HOME_PATH) this.homeView.applyFilter(tab);
      else await this.load(tab, { force: true });
      return;
    }

    // Virtual pages have no filesystem path to walk. Filter their displayed
    // items locally instead of sending explorer:// URLs to the backend.
    if (isVirtual(tab.path)) {
      tab.searching = false;
      tab.searchBusy = false;
      this.chrome.setSearchBusy(false);
      if (tab.path === HOME_PATH) this.homeView.applyFilter(tab);
      else store.emit('entries', tab);
      return;
    }

    if (!deep) {
      // Local filter — FileView applies `tab.query` itself.
      tab.searching = false;
      store.emit('entries', tab);
      return;
    }

    tab.searching = true;
    tab.searchBusy = true;
    tab.entries = [];
    this.chrome.setSearchBusy(true);
    store.emit('entries', tab);

    const searchPath = tab.path;
    const job = window.explorer.search(searchPath, query, (batch) => {
      if (this.searchJobs.get(tab.id) !== job || tab.path !== searchPath) return;
      tab.entries = tab.entries.concat(batch);
      store.emit('entries', tab);
    });
    this.searchJobs.set(tab.id, job);

    const result = await job.promise;
    if (this.searchJobs.get(tab.id) !== job || tab.path !== searchPath) return;
    this.searchJobs.delete(tab.id);
    tab.searchBusy = false;
    if (tab === store.activeTab) this.chrome.setSearchBusy(false);
    if (result.truncated) {
      toast({ kind: 'info', message: `Showing the first ${result.count} matches. Narrow the search to see fewer.` });
    }
  }

  cancelSearch(tab) {
    if (!tab) return;
    this.searchJobs.get(tab.id)?.cancel();
    this.searchJobs.delete(tab.id);
    tab.searching = false;
    tab.searchBusy = false;
    if (tab === store.activeTab) this.chrome?.setSearchBusy(false);
  }

  async syncClipboard() {
    const result = await window.explorer.clipboardRead();
    if (!result?.state) return;
    store.clipboard = result.state;
    this.chrome?.syncCommands();
  }

  /* ============================================================== actions */

  /** Everything the menus, command bar and keyboard can invoke. */
  get actions() {
    if (this._actions) return this._actions;

    const selected = () => store.selectedEntries();
    const selectedPaths = () => selected().map((e) => e.path);
    const currentDir = () => {
      const tab = store.activeTab;
      return isVirtual(tab.path) ? store.env.home : tab.path;
    };

    this._actions = {
      /* --- clipboard ------------------------------------------------- */
      cut: async () => {
        const paths = selectedPaths();
        if (!paths.length) return;
        const result = await window.explorer.clipboardWrite(paths, true);
        store.clipboard = result.state;
        this.renderContent();
        this.chrome.syncCommands();
      },
      copy: async () => {
        const paths = selectedPaths();
        if (!paths.length) return;
        const result = await window.explorer.clipboardWrite(paths, false);
        store.clipboard = result.state;
        this.chrome.syncCommands();
      },
      paste: async () => {
        const read = await window.explorer.clipboardRead();
        const state = read.state;
        if (!state.paths.length) return;
        const result = await this.transfer(state.cut ? 'move' : 'copy', state.paths, currentDir());
        if (state.cut) {
          const moved = new Set((result.results || []).filter((r) => r.ok).map((r) => r.src));
          const remaining = state.paths.filter((path) => !moved.has(path));
          store.clipboard = { paths: remaining, cut: remaining.length > 0 };
          await window.explorer.clipboardWrite(remaining, remaining.length > 0);
        }
        this.chrome.syncCommands();
      },
      copyPath: () => {
        const paths = selectedPaths();
        if (!paths.length) return;
        window.explorer.copyText(paths.join('\n'));
        toast({ kind: 'success', message: paths.length === 1 ? 'Path copied.' : `${paths.length} paths copied.`, timeout: 2200 });
      },
      copyTextToClipboard: (text) => {
        window.explorer.copyText(text);
        toast({ kind: 'success', message: 'Copied.', timeout: 2000 });
      },

      /* --- open ------------------------------------------------------ */
      open: () => this.activate(selected()[0]),
      openInNewTab: () => {
        for (const entry of selected().filter((e) => e.isDir)) {
          store.addTab(entry.path, { activate: false });
        }
        this.chrome.renderTabs();
      },
      openInNewWindow: (entries = selected()) => {
        for (const entry of entries.filter((e) => e.isDir)) {
          window.explorer.window.newWindow(entry.path);
        }
      },
      openPathInNewTab: (path) => {
        const tab = store.addTab(path);
        this.navigate(path, { tab, replace: true });
      },
      openPathInNewWindow: (path) => window.explorer.window.newWindow(path),

      /** Lazily fetch the "Open with" list for a file. */
      openWithSubmenu: async (entry) => {
        const result = await window.explorer.openWithList(entry.path);
        const apps = (result.apps || []).slice(0, 24);
        if (!apps.length) return [{ label: 'No applications found', disabled: true }];
        return [
          ...apps.map((app) => ({
            label: app.name,
            action: async () => {
              const r = await window.explorer.openWith(entry.path, app);
              if (!r.ok) toast({ kind: 'error', message: r.error });
            },
          })),
        ];
      },

      openTerminal: async () => {
        const dir = currentDir();
        const result = await window.explorer.openWith(dir, {
          name: 'Terminal',
          path: store.env.platform === 'darwin' ? '/System/Applications/Utilities/Terminal.app' : null,
          exec: store.env.platform === 'darwin' ? null : 'x-terminal-emulator --working-directory',
        });
        if (!result.ok) toast({ kind: 'error', message: result.error });
      },

      reveal: () => {
        const paths = selectedPaths();
        if (paths.length) window.explorer.reveal(paths[0]);
      },
      revealPath: (path) => window.explorer.reveal(path),

      /* --- create ---------------------------------------------------- */
      newFolder: async () => {
        const result = await window.explorer.newFolder(currentDir(), 'New folder');
        if (!result.ok) return toast({ kind: 'error', message: result.error });
        this.pushUndo({ kind: 'create', path: result.path });
        await this.refresh();
        // Explorer drops you straight into rename on a new folder.
        const tab = store.activeTab;
        store.setSelection(tab, [result.path], { anchor: result.path, focused: result.path });
        requestAnimationFrame(() => this.fileView.beginRename(result.path));
      },
      newFile: async (name) => {
        const result = await window.explorer.newFile(currentDir(), name, '');
        if (!result.ok) return toast({ kind: 'error', message: result.error });
        this.pushUndo({ kind: 'create', path: result.path });
        await this.refresh();
        const tab = store.activeTab;
        store.setSelection(tab, [result.path], { anchor: result.path, focused: result.path });
        requestAnimationFrame(() => this.fileView.beginRename(result.path));
      },
      newShortcut: async () => {
        const target = await window.explorer.pickFolder(currentDir());
        if (!target.ok) return;
        const result = await window.explorer.createShortcut(target.path, currentDir());
        if (!result.ok) return toast({ kind: 'error', message: result.error });
        await this.refresh();
      },
      newZip: async () => {
        const paths = selectedPaths();
        if (!paths.length) {
          return toast({ kind: 'info', message: 'Select the items you want to compress first.' });
        }
        this.actions.compress();
      },
      createShortcut: async () => {
        for (const entry of selected()) {
          const result = await window.explorer.createShortcut(entry.path, currentDir());
          if (!result.ok) toast({ kind: 'error', message: result.error });
        }
        await this.refresh();
      },
      compress: async () => {
        const paths = selectedPaths();
        if (!paths.length) return;
        const result = await window.explorer.compress(paths, currentDir());
        if (!result.ok) return toast({ kind: 'error', message: result.error });
        await this.refresh();
        toast({ kind: 'success', message: `Created ${basename(result.path)}.`, timeout: 3000 });
      },

      /* --- modify ---------------------------------------------------- */
      rename: () => {
        const entries = selected();
        if (!entries.length || isVirtual(store.activeTab.path)) return;
        if (entries.length === 1) return this.fileView.beginRename(entries[0].path);
        this.batchRename(entries);
      },
      delete: () => this.deleteSelection(false),
      deletePermanently: () => this.deleteSelection(true),

      share: async () => {
        const paths = selectedPaths();
        if (!paths.length) return;
        // Nothing on macOS/Linux matches Windows' share sheet; copying the paths
        // is the honest equivalent, and we say so rather than failing silently.
        window.explorer.copyText(paths.join('\n'));
        toast({
          kind: 'info',
          title: 'Paths copied',
          message: 'There’s no system share sheet here, so the file paths were copied instead.',
        });
      },

      toggleFavorite: async () => {
        const entries = selected();
        if (entries.length !== 1) return;
        const result = await window.explorer.toggleFavorite(entries[0].path);
        store.updateSettings({ favorites: result.favorites });
        this.applySettings();
      },
      pin: async () => {
        for (const entry of selected().filter((e) => e.isDir)) {
          const result = await window.explorer.togglePinned({ name: entry.name, path: entry.path, icon: 'folders/folder' });
          store.updateSettings({ pinned: result.pinned });
        }
        this.sidebar.render();
      },
      togglePin: async (item) => {
        const result = await window.explorer.togglePinned({ name: item.name, path: item.path, icon: 'folders/folder' });
        store.updateSettings({ pinned: result.pinned });
        this.sidebar.render();
      },

      /* --- selection -------------------------------------------------- */
      selectAll: () => {
        const tab = store.activeTab;
        const entries = tab.path === HOME_PATH ? tab.entries : this.fileView.view;
        store.setSelection(tab, entries.map((e) => e.path));
      },
      selectNone: () => store.clearSelection(store.activeTab),
      invertSelection: () => {
        const tab = store.activeTab;
        const entries = tab.path === HOME_PATH ? tab.entries : this.fileView.view;
        const inverted = entries.filter((e) => !tab.selection.has(e.path)).map((e) => e.path);
        store.setSelection(tab, inverted);
      },

      /* --- view ------------------------------------------------------- */
      setView: (mode) => this.setSettings({ viewMode: mode }),
      setSort: (key) => this.setSettings({ sortKey: key }),
      setSortDir: (dir) => this.setSettings({ sortDir: dir }),
      setGroup: (key) => this.setSettings({ groupBy: key }),
      setFilter: (key) => this.setSettings({ filter: key }),
      setTheme: (theme) => this.setSettings({ theme }),
      setWindowButtons: (kind) => this.setSettings({ windowButtons: kind }),
      toggleGlass: () => this.setSettings({ glass: !store.settings.glass }),
      setGlassLevel: (level) => this.setSettings({ glass: true, glassLevel: level }),
      toggleCompact: () => this.setSettings({ compact: !store.settings.compact }),
      toggleHidden: async () => {
        await this.setSettings({ showHidden: !store.settings.showHidden });
        await this.refresh();
      },
      toggleExtensions: () => this.setSettings({ showExtensions: !store.settings.showExtensions }),
      toggleNav: () => this.setSettings({ navPane: store.settings.navPane === false }),
      toggleDetails: () => {
        this.setSettings({ detailsPane: !store.settings.detailsPane, previewPane: false });
        this.detailsPane.update();
      },
      togglePreview: () => {
        this.setSettings({ previewPane: !store.settings.previewPane, detailsPane: false });
        this.previewPane.update();
      },

      /* --- tabs ------------------------------------------------------- */
      newTab: () => {
        const tab = store.addTab(HOME_PATH);
        this.navigate(HOME_PATH, { tab, replace: true });
      },
      duplicateTab: (source) => {
        const tab = store.addTab(source.path);
        this.navigate(source.path, { tab, replace: true });
      },
      closeTab: (tab) => store.closeTab(tab.id),
      closeOtherTabs: (keep) => {
        for (const tab of [...store.tabs]) if (tab.id !== keep.id) store.closeTab(tab.id);
      },
      closeTabsToRight: (from) => {
        const index = store.tabs.indexOf(from);
        for (const tab of store.tabs.slice(index + 1)) store.closeTab(tab.id);
      },

      /* --- misc ------------------------------------------------------- */
      refresh: () => this.refresh(),
      navigate: (path) => this.navigate(path),
      canUndo: () => this.undoStack.length > 0,
      undo: () => this.undo(),
      properties: () => {
        const entries = selected();
        this.showProperties(entries[0], entries.length > 1 ? entries : null);
      },
      pathProperties: async (path) => {
        const result = await window.explorer.stat(path);
        if (result.ok) this.showProperties(result.entry);
      },
      folderProperties: async () => {
        const tab = store.activeTab;
        if (isVirtual(tab.path)) return;
        const result = await window.explorer.stat(tab.path);
        if (result.ok) this.showProperties(result.entry);
      },
      options: () => this.showOptions(),
      setup: () => setup.open(),
      quickLook: () => this.toggleQuickLook(),

      /* --- archives --------------------------------------------------- */
      canExtract: () => typeof window.explorer.extract === 'function',
      extract: async () => {
        const entry = selected()[0];
        if (!entry || entry.isDir || !window.explorer.extract) return;
        const result = await window.explorer.extract(entry.path, dirname(entry.path));
        if (!result.ok) return toast({ kind: 'error', title: 'Couldn’t extract', message: result.error });
        this.pushUndo({ kind: 'create', path: result.path });
        await this.refresh();
        const tab = store.activeTab;
        store.setSelection(tab, [result.path], { anchor: result.path, focused: result.path });
        toast({ kind: 'success', message: `Extracted to ${basename(result.path)}.`, timeout: 3000 });
      },

      /* --- about & help ----------------------------------------------- */
      about: () => this.showAbout(),
      shortcuts: () => this.showShortcuts(),
      canCheckUpdates: () => !!window.explorer.app?.checkUpdates,
      checkUpdates: () => this.checkUpdates(),
    };
    return this._actions;
  }

  /* ============================================== file operation wrappers */

  /**
   * Files dragged in from outside. Electron resolves them to real paths and the
   * normal transfer handles it; in the browser there are no paths, only handles,
   * so the backend copies them itself.
   */
  async importDrop(dataTransfer, destination) {
    if (!window.explorer.importDrop) return;
    const result = await window.explorer.importDrop(dataTransfer, destination);
    if (!result.ok) {
      toast({ kind: 'error', title: 'Couldn’t copy these items', message: result.error });
    }
    if (result.imported) await this.refresh();
  }

  /** Copy or move with a progress dialog and a working Cancel. */
  async transfer(mode, sources, destination) {
    const label = mode === 'copy' ? 'Copying' : 'Moving';
    const job = window.explorer.transfer(mode, sources, destination, (progress) => {
      dialog.update(progress);
    });
    const dialog = transferDialog({
      title: `${label} ${pluralItems(sources.length)}`,
      onCancel: () => job.cancel(),
    });

    const result = await job.promise;
    dialog.close();

    const failures = (result.results || []).filter((r) => !r.ok);
    if (failures.length) {
      toast({
        kind: 'error',
        title: `Couldn’t ${mode} ${pluralItems(failures.length)}`,
        message: failures[0].error,
      });
    }
    if (mode === 'move' && !result.cancelled) {
      this.pushUndo({ kind: 'move', results: result.results, from: sources, to: destination });
    }
    await this.refresh();
    return result;
  }

  /** Delete, honouring Shift for a permanent removal. */
  async deleteSelection(permanent) {
    const entries = store.selectedEntries();
    if (!entries.length) return;
    const paths = entries.map((e) => e.path);

    if (permanent) {
      const label = entries.length === 1 ? `"${entries[0].name}"` : pluralItems(entries.length);
      const confirmed = await confirmDialog({
        title: 'Delete permanently?',
        message: `Are you sure you want to permanently delete ${label}?`,
        detail: 'This can’t be undone.',
        confirmLabel: 'Delete',
        cancelLabel: 'Cancel',
        danger: true,
      });
      if (!confirmed) return;
      const result = await window.explorer.deletePermanently(paths);
      if (!result.ok) {
        const failure = result.results.find((r) => !r.ok);
        toast({ kind: 'error', title: 'Couldn’t delete', message: failure.error });
      }
    } else {
      const result = await window.explorer.trash(paths);
      if (!result.ok) {
        const failure = result.results.find((r) => !r.ok);
        toast({ kind: 'error', title: 'Couldn’t move to Recycle Bin', message: failure.error });
      } else {
        toast({
          kind: 'success',
          message: `Moved ${pluralItems(paths.length)} to the Recycle Bin.`,
          timeout: 3000,
        });
      }
    }
    await this.refresh();
  }

  async rename(entry, name) {
    const result = await window.explorer.rename(entry.path, name);
    if (!result.ok) {
      toast({ kind: 'error', title: 'Couldn’t rename', message: result.error });
      return;
    }
    this.pushUndo({ kind: 'rename', from: result.path, to: entry.path });
    await this.refresh();
    const tab = store.activeTab;
    store.setSelection(tab, [result.path], { anchor: result.path, focused: result.path });
  }

  /**
   * Renaming several items at once works as it does in Explorer: one new name,
   * numbered "Name (1)", "Name (2)"…, each item keeping its own extension.
   * Items are numbered in the order they are listed.
   */
  async batchRename(entries) {
    const order = new Map(this.fileView.view.map((e, i) => [e.path, i]));
    const sorted = [...entries].sort((a, b) => (order.get(a.path) ?? 0) - (order.get(b.path) ?? 0));
    const first = sorted[0];
    const firstDot = first.isDir ? -1 : first.name.lastIndexOf('.');
    const suggestion = firstDot > 0 ? first.name.slice(0, firstDot) : first.name;

    const base = (await promptDialog({
      title: `Rename ${sorted.length} items`,
      message: 'Each item gets this name followed by a number, and keeps its own extension.',
      value: suggestion,
      selectStem: false,
    }))?.trim();
    if (!base) return;

    const renamed = [];
    const failures = [];
    for (let i = 0; i < sorted.length; i++) {
      const entry = sorted[i];
      const dot = entry.isDir ? -1 : entry.name.lastIndexOf('.');
      const ext = dot > 0 ? entry.name.slice(dot) : '';
      const name = `${base} (${i + 1})${ext}`;
      if (name === entry.name) continue;
      const result = await window.explorer.rename(entry.path, name);
      if (result.ok) {
        renamed.push(result.path);
        this.pushUndo({ kind: 'rename', from: result.path, to: entry.path });
      } else {
        failures.push(`${entry.name}: ${result.error}`);
      }
    }
    await this.refresh();
    if (renamed.length) store.setSelection(store.activeTab, renamed, { anchor: renamed[0], focused: renamed[0] });
    if (failures.length) {
      toast({ kind: 'error', title: `Couldn’t rename ${pluralItems(failures.length)}`, message: failures[0] });
    }
  }

  /* ----------------------------------------------------------------- about */

  async showAbout() {
    const env = store.env;
    const lines = [
      env.releaseLabel ? `Version ${env.releaseLabel}` : null,
      env.versions?.electron ? `Electron ${env.versions.electron} · Chromium ${env.versions.chrome} · ${env.arch || ''}`.trim() : null,
      '',
      'Copyright © 2026 Matthew Coto. MIT License.',
      'Windows 11 icons from the WindowsIcons pack (HaydenReeve).',
    ].filter((line) => line !== null);
    const canOpen = !!window.explorer.app?.openExternal && env.repo;
    const result = await showDialog({
      title: 'File Explorer',
      message: 'Windows 11’s File Explorer, rebuilt for macOS and Linux with a Liquid Glass finish.',
      detail: lines.join('\n'),
      buttons: [
        ...(canOpen ? [{ label: 'GitHub', value: 'github' }] : []),
        ...(this.actions.canCheckUpdates() ? [{ label: 'Check for updates', value: 'updates' }] : []),
        { label: 'OK', value: 'ok', primary: true, cancel: true },
      ],
    });
    if (result.value === 'github') window.explorer.app.openExternal(env.repo);
    if (result.value === 'updates') this.checkUpdates();
  }

  async checkUpdates() {
    if (!window.explorer.app?.checkUpdates) return;
    const dismiss = toast({ kind: 'info', message: 'Checking for updates…', timeout: 0 });
    const result = await window.explorer.app.checkUpdates();
    dismiss();
    if (!result.ok) return toast({ kind: 'error', title: 'Couldn’t check for updates', message: result.error });
    if (!result.latest) {
      return toast({ kind: 'info', message: 'No releases have been published yet.', timeout: 4000 });
    }
    if (!result.newer) {
      return toast({ kind: 'success', title: 'You’re up to date', message: `File Explorer ${result.current} is the latest version.`, timeout: 4000 });
    }
    const choice = await showDialog({
      title: 'An update is available',
      message: `File Explorer ${result.latest} is available. You have ${result.current}.`,
      detail: 'Download the new disk image, quit File Explorer, and drag the new version into Applications to replace this one.',
      buttons: [
        { label: result.download ? 'Download' : 'View release', value: 'go', primary: true },
        { label: 'Later', value: null, cancel: true },
      ],
    });
    if (choice.value === 'go') window.explorer.app.openExternal(result.download || result.url);
  }

  showShortcuts() {
    const mac = store.env.platform === 'darwin';
    const m = (k) => (mac ? `⌘${k}` : `Ctrl+${k}`);
    const ms = (k) => (mac ? `⇧⌘${k}` : `Ctrl+Shift+${k}`);
    const rows = [
      ['Open / go into', mac ? `Enter or ${m('↓')}` : 'Enter'],
      ['Up one level', mac ? m('↑') : 'Alt+↑'],
      ['Back / Forward', mac ? `${m('[')}  ${m(']')}` : 'Alt+←  Alt+→'],
      ['Quick Look', 'Space'],
      ['Rename (several = numbered)', 'F2'],
      ['Move to Recycle Bin', mac ? m('⌫') : 'Delete'],
      ['Delete permanently', 'Shift+Delete'],
      ['New folder', ms('N')],
      ['New tab / Close tab', `${m('T')}  ${m('W')}`],
      ['New window', m('N')],
      ['Search', m('F')],
      ['Address bar', m('L')],
      ['Copy as path', ms('C')],
      ['Show hidden items', ms('.')],
      ['View modes', `${ms('1')} … ${ms('8')}`],
      ['Properties', mac ? m('I') : 'Alt+Enter'],
      ['Undo', m('Z')],
    ];
    const width = Math.max(...rows.map(([label]) => label.length)) + 3;
    return showDialog({
      title: 'Keyboard shortcuts',
      wide: true,
      detail: rows.map(([label, keys]) => label.padEnd(width, ' ') + keys).join('\n'),
      buttons: [{ label: 'OK', value: 'ok', primary: true, cancel: true }],
    });
  }

  /* ----------------------------------------------------------------- undo */

  pushUndo(record) {
    this.undoStack.push(record);
    if (this.undoStack.length > 20) this.undoStack.shift();
  }

  async undo() {
    const record = this.undoStack.pop();
    if (!record) return;

    if (record.kind === 'rename') {
      await window.explorer.rename(record.from, basename(record.to));
    } else if (record.kind === 'create') {
      await window.explorer.trash([record.path]);
    } else if (record.kind === 'move') {
      // Move each item back to where it came from.
      for (const result of record.results.filter((r) => r.ok)) {
        await window.explorer.transfer('move', [result.path], dirname(result.src), () => {}).promise;
      }
    }
    await this.refresh();
  }

  /* ============================================================== dialogs */

  /**
   * Properties for one item or a whole selection. Folder sizes are counted
   * live, the way Explorer's General tab ticks upward, and the count stops as
   * soon as the dialog closes.
   */
  async showProperties(entry, entries = null) {
    const many = entries && entries.length > 1 ? entries : null;
    if (!entry && !many) return;
    const jobs = [];

    if (many) {
      const files = many.filter((e) => !e.isDir);
      const folders = many.filter((e) => e.isDir);
      const parents = new Set(many.map((e) => dirname(e.path)));
      const fileBytes = files.reduce((sum, e) => sum + (e.size || 0), 0);
      const describe = (bytes, extraFiles, pending) => [
        `Contains:  ${files.length + extraFiles} file${files.length + extraFiles === 1 ? '' : 's'}${folders.length ? `, ${folders.length} folder${folders.length === 1 ? '' : 's'}` : ''}`,
        `Location:  ${parents.size === 1 ? [...parents][0] : 'Various folders'}`,
        `Size:  ${formatSize(bytes)} (${formatBytes(bytes)})${pending ? '  — counting…' : ''}`,
      ].join('\n');
      await showDialog({
        title: `${many.length} items selected`,
        detail: describe(fileBytes, 0, folders.length > 0),
        buttons: [{ label: 'OK', value: 'ok', primary: true }],
        onOpen: ({ setDetail }) => {
          if (!folders.length || !window.explorer.folderSize) return;
          const totals = new Map();
          const repaint = (pending) => {
            let bytes = fileBytes;
            let count = 0;
            for (const t of totals.values()) { bytes += t.bytes || 0; count += t.files || 0; }
            setDetail(describe(bytes, count, pending));
          };
          const finished = new Set();
          for (const folder of folders) {
            const job = window.explorer.folderSize(folder.path, (p) => {
              // A late progress tick must not undo a finished total.
              if (finished.has(folder.path)) return;
              totals.set(folder.path, p);
              repaint(true);
            });
            jobs.push(job);
            job.promise.then((r) => {
              finished.add(folder.path);
              if (r?.ok) totals.set(folder.path, { ...totals.get(folder.path), ...r });
              repaint(finished.size < folders.length);
            });
          }
        },
        onClose: () => jobs.forEach((job) => job.cancel()),
      });
      return;
    }

    const lines = (size) => [
      ['Type', kindOf(entry)],
      ['Location', dirname(entry.path)],
      ['Size', size],
      ['Created', formatDate(entry.birthtime)],
      ['Modified', formatDate(entry.mtime)],
      ['Accessed', formatDate(entry.atime)],
    ].map(([k, v]) => `${k}:  ${v}`).join('\n');
    const canCount = entry.isDir && !isVirtual(entry.path) && window.explorer.folderSize;

    await showDialog({
      title: entry.name,
      detail: lines(entry.isDir ? (canCount ? 'Calculating…' : '—') : `${formatSize(entry.size)} (${formatBytes(entry.size)})`),
      buttons: [{ label: 'OK', value: 'ok', primary: true }],
      onOpen: ({ setDetail }) => {
        if (!canCount) return;
        const show = (r, pending) => {
          const contains = r.files != null ? `, ${pluralItems(r.files)}${r.folders ? `, ${r.folders} folders` : ''}` : '';
          setDetail(lines(`${formatSize(r.bytes || 0)} (${formatBytes(r.bytes || 0)})${contains}${pending ? '  — counting…' : r.partial || r.truncated ? '  (partial)' : ''}`));
        };
        let last = {};
        let finished = false;
        const job = window.explorer.folderSize(entry.path, (p) => {
          if (finished) return;
          last = p;
          show(p, !p.done);
        });
        jobs.push(job);
        job.promise.then((r) => {
          finished = true;
          if (r?.ok) show({ ...last, ...r }, false);
          else setDetail(lines('Unavailable'));
        });
      },
      onClose: () => jobs.forEach((job) => job.cancel()),
    });
  }

  async showOptions() {
    const result = await showDialog({
      title: 'Folder Options',
      message: 'Choose what File Explorer opens to when it starts.',
      buttons: [
        { label: 'Home', value: 'home', primary: store.settings.launchTo === 'home' },
        { label: 'This PC', value: 'thispc' },
        { label: 'Cancel', value: null, cancel: true },
      ],
    });
    if (result.value) await this.setSettings({ launchTo: result.value });
  }

  /* ============================================================ QuickLook */

  toggleQuickLook() {
    const tab = store.activeTab;
    const entries = store.selectedEntries(tab);
    if (!entries.length) return;

    quicklook.toggle(entries[0], (delta) => {
      const view = this.fileView.view;
      const current = view.findIndex((e) => e.path === (tab.focused || entries[0].path));
      const next = view[current + delta];
      if (!next) return null;
      store.setSelection(tab, [next.path], { anchor: next.path, focused: next.path });
      return next;
    });
  }

  /* ========================================================= handler sets */

  chromeHandlers() {
    const a = this.actions;
    return {
      back: () => this.back(),
      forward: () => this.forward(),
      up: () => this.up(),
      refresh: () => this.refresh(),
      navigate: (path) => this.navigate(path),
      navigatePath: (path) => this.navigatePath(path),
      search: (q, opts) => this.search(q, opts),
      newTab: () => a.newTab(),
      setView: (mode) => a.setView(mode),
      command: (name) => this.command(name),

      newMenu: (anchor) => openMenu(menudefs.newMenu(a), { anchor }),
      sortMenu: (anchor) => openMenu(menudefs.sortMenu(a), { anchor }),
      viewMenu: (anchor) => openMenu(menudefs.viewMenu(a), { anchor }),
      filterMenu: (anchor) => openMenu(menudefs.filterMenu(a), { anchor }),
      overflowMenu: (anchor) => openMenu(menudefs.overflowMenu(a), { anchor, align: 'end' }),
      tabContextMenu: (event, tab) => openMenu(menudefs.tabMenu(tab, a), { x: event.clientX, y: event.clientY }),
      crumbContextMenu: (event, path) => openMenu(menudefs.sidebarMenu({ path, name: basename(path) }, a), { x: event.clientX, y: event.clientY }),
      crumbDropdown: (anchor, path) => this.showCrumbDropdown(anchor, path),
    };
  }

  sidebarHandlers() {
    const a = this.actions;
    return {
      navigate: (path) => this.navigate(path),
      contextMenu: (event, item) => openMenu(menudefs.sidebarMenu(item, a), { x: event.clientX, y: event.clientY }),
      drop: (paths, destination, mode) => this.transfer(mode, paths, destination),
      importDrop: (dataTransfer, destination) => this.importDrop(dataTransfer, destination),
      connectFolder: () => window.explorer.connectFolder?.(),
    };
  }

  fileViewHandlers() {
    const a = this.actions;
    return {
      activate: (entry) => this.activate(entry),
      navigate: (path, opts) => this.navigate(path, opts),
      rename: (entry, name) => this.rename(entry, name),
      setSettings: (patch) => this.setSettings(patch),
      drop: (paths, destination, mode) => this.transfer(mode, paths, destination),
      importDrop: (dataTransfer, destination) => this.importDrop(dataTransfer, destination),
      quickLook: () => this.toggleQuickLook(),
      itemContextMenu: (event, entries) => this.openFileMenu(event, entries),
      backgroundContextMenu: (event) => openMenu(menudefs.backgroundMenu(a), { x: event.clientX, y: event.clientY }),
    };
  }

  homeHandlers() {
    return {
      activate: (entry) => this.activate(entry),
      itemContextMenu: (event, entries) => this.openFileMenu(event, entries),
      backgroundContextMenu: (event) =>
        openMenu(menudefs.backgroundMenu(this.actions), { x: event.clientX, y: event.clientY }),
      onLoaded: () => {
        this.chrome.renderStatus();
        this.detailsPane.update();
      },
    };
  }

  /**
   * Open the file menu, resolving any lazy submenu (currently "Open with")
   * before the menu is built so the flyout never shows a stale placeholder.
   */
  async openFileMenu(event, entries) {
    const tab = store.activeTab;
    const paths = entries.map((entry) => entry.path);
    if (tab && (tab.selection.size !== paths.length || paths.some((path) => !tab.selection.has(path)))) {
      store.setSelection(tab, paths, { anchor: paths[0] || null, focused: paths[0] || null });
    }
    const items = menudefs.fileMenu(entries, this.actions);
    const x = event.clientX;
    const y = event.clientY;

    const lazy = items.find((item) => item?.lazy);
    if (lazy) {
      // Resolve in the background; the menu opens immediately with a placeholder
      // and the submenu is swapped in when the app list arrives.
      lazy.lazy().then((resolved) => {
        lazy.items = resolved;
      });
    }
    openMenu(items, { x, y });
  }

  /** The ">" between breadcrumbs lists that folder's subfolders. */
  async showCrumbDropdown(anchor, path) {
    if (isVirtual(path)) {
      return openMenu([
        { label: 'Home', icon: 'home', action: () => this.navigate(HOME_PATH) },
        { label: 'This PC', icon: 'monitor', action: () => this.navigate(THIS_PC_PATH) },
      ], { anchor });
    }
    const result = await window.explorer.readDir(path);
    const folders = (result.entries || []).filter((e) => e.isDir).slice(0, 40);
    const items = folders.length
      ? folders.map((entry) => ({
          label: entry.name,
          image: packIcon('folders/folder', 32),
          action: () => this.navigate(entry.path),
        }))
      : [{ label: 'No subfolders', disabled: true }];
    openMenu(items, { anchor });
  }

  /* ======================================================= command router */

  /** Single entry point for menu items, buttons and the native menu bar. */
  command(name) {
    const a = this.actions;

    // The native Edit menu's shortcuts are file commands. While the user is
    // typing in a text field they must edit the text instead — otherwise ⌘C in
    // the address bar copies the selected files, and ⌘⌫ trashes them.
    const field = document.activeElement;
    const typing = field && (field.matches?.('input, textarea') || field.isContentEditable);
    const TEXT_EDITS = {
      cut: 'cut', copy: 'copy', paste: 'paste', 'select-all': 'selectAll',
      undo: 'undo', redo: 'redo', delete: null, rename: null, open: null,
    };
    if (typing && name in TEXT_EDITS) {
      const edit = TEXT_EDITS[name];
      if (!edit) return; // the field handles its own keys; never act on files
      if (window.explorer.window.edit) return window.explorer.window.edit(edit);
      return document.execCommand(edit);
    }

    const map = {
      undo: a.undo,
      redo: () => {},
      about: a.about,
      'check-updates': a.checkUpdates,
      shortcuts: a.shortcuts,
      extract: a.extract,
      'new-tab': a.newTab,
      'close-tab': () => store.closeTab(store.activeTabId),
      'new-folder': a.newFolder,
      open: a.open,
      rename: a.rename,
      properties: a.properties,
      cut: a.cut,
      copy: a.copy,
      paste: a.paste,
      delete: a.delete,
      'select-all': a.selectAll,
      'invert-selection': a.invertSelection,
      search: () => this.chrome.focusSearch(),
      refresh: () => this.refresh(),
      back: () => this.back(),
      forward: () => this.forward(),
      up: () => this.up(),
      'go:home': () => this.navigate(HOME_PATH),
      'go:thispc': () => this.navigate(THIS_PC_PATH),
      'focus:address': () => this.chrome.focusAddress(),
      'toggle:nav': a.toggleNav,
      'toggle:details': a.toggleDetails,
      'toggle:preview': a.togglePreview,
      'toggle:hidden': a.toggleHidden,
      'toggle:extensions': a.toggleExtensions,
      'toggle:glass': a.toggleGlass,
      options: a.options,
      setup: a.setup,
      share: a.share,
    };

    if (name.startsWith('view:')) return a.setView(name.slice(5));
    // Sent by the main process when the OS asks us to open a folder.
    if (name.startsWith('open-path:')) return a.openPathInNewTab(name.slice(10));
    map[name]?.();
  }

  /* ====================================================== global bindings */

  bindGlobalKeys() {
    document.addEventListener('keydown', (event) => {
      // Menus, dialogs and Quick Look own the keyboard while they're up.
      if (isMenuOpen() || quicklook.isOpen()) return;
      if (event.target.matches('input, textarea')) return;

      const mod = store.env.platform === 'darwin' ? event.metaKey : event.ctrlKey;
      const a = this.actions;

      if (mod && event.shiftKey) {
        switch (event.key.toLowerCase()) {
          case 'n': event.preventDefault(); return a.newFolder();
          case 'p': event.preventDefault(); return a.toggleDetails();
          case 'h': event.preventDefault(); return this.navigate(HOME_PATH);
          case 'c': event.preventDefault(); return a.copyPath();
          case '.': event.preventDefault(); return a.toggleHidden();
          // There is no file redo; swallow it so it doesn't fall through to undo.
          case 'z': event.preventDefault(); return;
        }
        // Ctrl/Cmd+Shift+1..8 switch view modes, as on Windows.
        const modes = ['icons-xlarge', 'icons-large', 'icons-medium', 'icons-small', 'list', 'details', 'tiles', 'content'];
        const index = Number(event.key) - 1;
        if (index >= 0 && index < modes.length) {
          event.preventDefault();
          return a.setView(modes[index]);
        }
      }

      if (mod) {
        switch (event.key.toLowerCase()) {
          case 'x': event.preventDefault(); return a.cut();
          case 'c': event.preventDefault(); return a.copy();
          case 'v': event.preventDefault(); return a.paste();
          case 'a': event.preventDefault(); return a.selectAll();
          case 'z': event.preventDefault(); return a.undo();
          case 'f': event.preventDefault(); return this.chrome.focusSearch();
          case 'l': event.preventDefault(); return this.chrome.focusAddress();
          case 'r': event.preventDefault(); return this.refresh();
          case 't': event.preventDefault(); return a.newTab();
          case 'w': event.preventDefault(); return store.closeTab(store.activeTabId);
          case 'n': event.preventDefault(); return window.explorer.window.newWindow();
          case 'i': event.preventDefault(); return a.properties();
        }
        // macOS Finder navigation: Cmd+↑ goes up, Cmd+↓ opens.
        if (event.key === 'ArrowUp') { event.preventDefault(); return this.up(); }
        if (event.key === 'ArrowDown') { event.preventDefault(); return a.open(); }
        if (event.key === '[') { event.preventDefault(); return this.back(); }
        if (event.key === ']') { event.preventDefault(); return this.forward(); }
        if (event.key === 'Backspace') { event.preventDefault(); return a.delete(); }
      }

      if (event.altKey) {
        if (event.key === 'ArrowLeft') { event.preventDefault(); return this.back(); }
        if (event.key === 'ArrowRight') { event.preventDefault(); return this.forward(); }
        if (event.key === 'ArrowUp') { event.preventDefault(); return this.up(); }
        if (event.key.toLowerCase() === 'p') { event.preventDefault(); return a.togglePreview(); }
        if (event.key === 'Enter') { event.preventDefault(); return a.properties(); }
      }

      switch (event.key) {
        case 'F2': event.preventDefault(); return a.rename();
        case 'F5': event.preventDefault(); return this.refresh();
        case 'Delete':
          event.preventDefault();
          return event.shiftKey ? a.deletePermanently() : a.delete();
        case 'Backspace':
          if (!mod) { event.preventDefault(); return this.back(); }
          return;
      }
    }, true);
  }

  /** Pane splitters, with the widths persisted. */
  bindSplitters() {
    const drag = (splitter, apply, commit) => {
      if (!splitter) return;
      splitter.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        splitter.dataset.dragging = 'true';
        const startX = event.clientX;
        const start = apply(null, 0);

        const onMove = (e) => apply(start, e.clientX - startX);
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          delete splitter.dataset.dragging;
          commit();
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
    };

    const root = this.nodes.root;
    drag(this.nodes.navSplitter,
      (start, delta) => {
        if (start === null) return this.nodes.sidebar.getBoundingClientRect().width;
        const width = Math.max(160, Math.min(420, start + delta));
        root.style.setProperty('--nav-width', `${width}px`);
        return start;
      },
      () => this.setSettings({ navPaneWidth: parseInt(root.style.getPropertyValue('--nav-width'), 10) })
    );

    const paneDrag = (splitter, pane) => drag(splitter,
      (start, delta) => {
        if (start === null) return pane.getBoundingClientRect().width;
        // The right-hand panes grow leftward, so the delta is inverted.
        const width = Math.max(220, Math.min(520, start - delta));
        root.style.setProperty('--details-width', `${width}px`);
        return start;
      },
      () => this.setSettings({ detailsPaneWidth: parseInt(root.style.getPropertyValue('--details-width'), 10) })
    );
    paneDrag(this.nodes.detailsSplitter, this.nodes.detailsPane);
    paneDrag(this.nodes.previewSplitter, this.nodes.previewPane);
  }

  /**
   * Feed the pointer position to the Liquid Glass sheen so highlights track the
   * cursor. Throttled to animation frames — this fires on every mouse move.
   */
  bindGlassPointer() {
    let queued = false;
    let lastEvent = null;

    document.addEventListener('pointermove', (event) => {
      lastEvent = event;
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        if (store.settings.glass === false) return;
        // Only the element under the pointer needs updating; walking every
        // glass surface each frame would be pointless work.
        const surface = lastEvent.target.closest?.('.glass--sheen');
        if (!surface) return;
        const rect = surface.getBoundingClientRect();
        surface.style.setProperty('--mx', `${((lastEvent.clientX - rect.left) / rect.width) * 100}%`);
        surface.style.setProperty('--my', `${((lastEvent.clientY - rect.top) / rect.height) * 100}%`);
      });
    }, { passive: true });
  }

  /** Events pushed from the main process. */
  bindMainEvents() {
    window.explorer.window.onState((state) => {
      if ('maximized' in state) this.chrome.setMaximized(state.maximized);
      if ('fullScreen' in state) this.chrome.setFullScreen(state.fullScreen);
    });

    window.explorer.window.onFocus((focused) => {
      this.nodes.root.dataset.focused = String(focused);
      if (focused) this.syncClipboard();
    });

    window.explorer.onThemeChanged(({ dark }) => {
      store.env.dark = dark;
      if (store.settings.theme === 'system') {
        this.nodes.root.dataset.theme = dark ? 'dark' : 'light';
      }
    });

    window.explorer.onMenuCommand((command) => this.command(command));

    // A watched folder changed on disk — reload, but debounced so a bulk
    // operation elsewhere doesn't trigger a reload per file.
    const reload = debounce(() => this.refresh(), 260);
    window.explorer.onWatchChanged(({ key }) => {
      if (key === store.activeTabId) reload();
    });

    // Web only: the set of connected folders is the navigation pane's model,
    // so connecting or forgetting one has to rebuild it.
    window.explorer.onRootsChanged?.(async () => {
      const result = await window.explorer.sidebar();
      store.sidebarModel = result.model;
      this.registerDisplayNames();
      this.sidebar.render();
      await this.refresh();
    });

    window.explorer.window.isMaximized().then((r) => this.chrome.setMaximized(r.maximized));
  }
}

/* ------------------------------------------------------------------ boot */

/**
 * Outside Electron there is no preload bridge.
 *
 * A browser that has the File System Access API gets the web backend, which is
 * a real one — it reads and writes the folders the user connects. Anything else
 * (Safari, Firefox) gets the development mock, so the UI is still walkable.
 */
if (!window.explorer) {
  const { installWebBackend } = await import('./webfs.js');
  if (!(await installWebBackend())) {
    const { installDevMock } = await import('./devmock.js');
    installDevMock();
  }
}

const app = new App();
app.start().catch((err) => {
  console.error('[explorer] failed to start', err);
  document.body.append(el('div', {
    style: { padding: '40px', fontFamily: 'system-ui', color: '#c42b1c' },
    text: `File Explorer couldn’t start: ${err.message}`,
  }));
});

// Exposed for debugging from the devtools console.
window.__explorer = { app, store };
