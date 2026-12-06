/**
 * Window chrome: tab strip, window buttons, address bar, search, command bar,
 * status bar.
 *
 * This module owns everything above and below the workspace. It renders from
 * the store and calls back into app.js for anything that changes state.
 */

import { el, clear, $, pathSegments, pluralItems, formatSize, debounce } from './util.js';
import { icon, iconHTML } from './glyphs.js';
import { packIcon, iconFor } from './fileicons.js';
import { store, HOME_PATH, THIS_PC_PATH, isVirtual, displayName, rootFor } from './state.js';

export class Chrome {
  /**
   * @param {object} nodes     the chrome elements from index.html
   * @param {object} handlers  callbacks into app.js
   */
  constructor(nodes, handlers) {
    this.nodes = nodes;
    this.handlers = handlers;
    this.editingAddress = false;

    this.buildNavbar();
    this.buildCommandBar();
    this.buildStatusBar();
    if (!store.env.nativeWindowButtons) this.bindWindowControls();
  }

  /* ================================================================ tabs */

  renderTabs() {
    const strip = this.nodes.tabstrip;
    clear(strip);
    strip.dataset.single = store.tabs.length === 1 ? 'true' : 'false';

    store.tabs.forEach((tab, index) => {
      const node = el('div.tab', {
        role: 'tab',
        'aria-label': displayName(tab.path),
        draggable: 'true',
        title: isVirtual(tab.path) ? displayName(tab.path) : tab.path,
        dataset: {
          id: tab.id,
          index: String(index),
          ...(tab.id === store.activeTabId ? { active: 'true' } : {}),
        },
        onclick: () => store.activateTab(tab.id),
        onauxclick: (e) => {
          if (e.button === 1) store.closeTab(tab.id); // middle-click closes
        },
        oncontextmenu: (e) => {
          e.preventDefault();
          this.handlers.tabContextMenu(e, tab);
        },
      });

      node.append(el('img.tab-icon', { src: this.tabIcon(tab), alt: '' }));
      node.append(el('span.tab-label', { text: displayName(tab.path) }));
      node.append(el('button.tab-close', {
        type: 'button',
        'aria-label': 'Close tab',
        html: iconHTML('close'),
        onclick: (e) => {
          e.stopPropagation();
          store.closeTab(tab.id);
        },
      }));

      this.bindTabDrag(node, tab);
      strip.append(node);
    });

    strip.append(el('button.tab-new', {
      type: 'button',
      'aria-label': 'New tab',
      title: `New tab (${store.env.platform === 'darwin' ? '⌘T' : 'Ctrl+T'})`,
      html: iconHTML('add'),
      onclick: () => this.handlers.newTab(),
    }));
  }

  tabIcon(tab) {
    if (tab.path === HOME_PATH) return packIcon('folders/explorer', 32);
    if (tab.path === THIS_PC_PATH) return packIcon('devices/computercase', 32);
    // A cloud root shows its provider's own icon in the tab.
    const override = store.displayNames.get(tab.path);
    if (override?.icon) return override.icon;
    return iconFor({ name: displayName(tab.path), isDir: true, ext: '' }, 32);
  }

  /** Drag a tab left or right to reorder it. */
  bindTabDrag(node, tab) {
    node.addEventListener('dragstart', (e) => {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/tab-id', tab.id);
    });
    node.addEventListener('dragover', (e) => {
      if (!e.dataTransfer.types.includes('text/tab-id')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
    });
    node.addEventListener('drop', (e) => {
      const id = e.dataTransfer.getData('text/tab-id');
      if (!id || id === tab.id) return;
      e.preventDefault();
      const from = store.tabs.findIndex((t) => t.id === id);
      const to = store.tabs.findIndex((t) => t.id === tab.id);
      store.moveTab(from, to);
    });
  }

  /* ====================================================== window buttons */

  bindWindowControls() {
    const controls = this.nodes.windowControls;
    clear(controls);

    const button = (className, label, glyph, action) =>
      el(`button.window-btn.${className}`, {
        type: 'button',
        'aria-label': label,
        title: label,
        html: iconHTML(glyph),
        onclick: action,
      });

    this.maximizeButton = button('window-btn--maximize', 'Maximize', 'winMaximize',
      () => window.explorer.window.toggleMaximize());

    controls.append(
      button('window-btn--minimize', 'Minimize', 'winMinimize', () => window.explorer.window.minimize()),
      this.maximizeButton,
      button('window-btn--close', 'Close', 'winClose', () => window.explorer.window.close())
    );

    // macOS traffic lights, shown only when the user opts into them.
    const lights = this.nodes.trafficLights;
    clear(lights);
    const light = (kind, label, glyph, action) => {
      const node = el(`button.traffic-light.traffic-light--${kind}`, {
        type: 'button', 'aria-label': label, title: label, onclick: action,
      });
      node.innerHTML = glyph;
      return node;
    };

    /*
     * Green is macOS's full-screen button rather than a maximise button, and
     * Option turns it into Zoom — which is what a title-bar double-click and
     * the Windows buttons do. It holds all three marks; CSS shows whichever one
     * matches what a click would do right now.
     */
    this.zoomLight = light(
      'maximize',
      'Enter Full Screen',
      iconHTML('macFullScreen') + iconHTML('macExitFullScreen') + iconHTML('macZoom'),
      (event) => (event.altKey
        ? window.explorer.window.toggleMaximize()
        : window.explorer.window.toggleFullScreen())
    );
    this.zoomLight.querySelectorAll('svg')
      .forEach((mark, i) => mark.classList.add(['is-enter', 'is-exit', 'is-zoom'][i]));

    lights.append(
      light('close', 'Close', iconHTML('macClose'), () => window.explorer.window.close()),
      light('minimize', 'Minimize', iconHTML('macMinimize'), () => window.explorer.window.minimize()),
      this.zoomLight
    );

    // Option swaps the green light to Zoom for as long as it's held.
    const setAlt = (down) => {
      document.documentElement.dataset.alt = String(down);
      this.syncZoomLabel();
    };
    window.addEventListener('keydown', (e) => e.key === 'Alt' && setAlt(true));
    window.addEventListener('keyup', (e) => e.key === 'Alt' && setAlt(false));
    // Releasing Option outside the window never reaches us, so assume it's up.
    window.addEventListener('blur', () => setAlt(false));

    // Double-clicking the title bar maximizes, as on both platforms.
    this.nodes.titlebar.addEventListener('dblclick', (e) => {
      if (e.target.closest('.tab, .tab-new, .window-btn, .traffic-light')) return;
      window.explorer.window.toggleMaximize();
    });
  }

  /** Full screen is the window's, not an element's — the main process owns it. */
  setFullScreen(fullScreen) {
    document.documentElement.dataset.fullscreen = String(fullScreen);
    this.syncZoomLabel();
  }

  /** The green light is labelled with whatever a click on it would do. */
  syncZoomLabel() {
    if (!this.zoomLight) return;
    const root = document.documentElement.dataset;
    const label = root.alt === 'true' ? 'Zoom'
      : root.fullscreen === 'true' ? 'Exit Full Screen'
        : 'Enter Full Screen';
    this.zoomLight.title = label;
    this.zoomLight.setAttribute('aria-label', label);
  }

  setMaximized(maximized) {
    document.documentElement.dataset.maximized = String(maximized);
    if (!this.maximizeButton) return;
    this.maximizeButton.innerHTML = iconHTML(maximized ? 'winRestore' : 'winMaximize');
    this.maximizeButton.title = maximized ? 'Restore Down' : 'Maximize';
    this.maximizeButton.setAttribute('aria-label', this.maximizeButton.title);
  }

  /* ========================================================= address bar */

  buildNavbar() {
    const bar = this.nodes.navbar;
    clear(bar);

    const iconButton = (label, glyph, action, id) => {
      const node = el('button.icon-button', {
        type: 'button', 'aria-label': label, title: label, html: iconHTML(glyph), onclick: action,
      });
      if (id) this[id] = node;
      return node;
    };

    const group = el('div.nav-group');
    const mod = store.env.platform === 'darwin' ? '⌘' : 'Ctrl+';
    group.append(
      iconButton('Back (Alt+Left)', 'back', () => this.handlers.back(), 'backButton'),
      iconButton('Forward (Alt+Right)', 'forward', () => this.handlers.forward(), 'forwardButton'),
      iconButton('Up to parent (Alt+Up)', 'up', () => this.handlers.up(), 'upButton'),
      iconButton(`Refresh (${mod}R)`, 'refresh', () => this.handlers.refresh())
    );
    bar.append(group);

    /* --- breadcrumb / path editor -------------------------------------- */
    this.addressBar = el('div.address-bar.glass.glass-control.glass-hover');
    this.crumbs = el('div.crumbs');
    this.addressFill = el('div.address-fill', {
      onclick: () => this.beginEditAddress(),
      title: 'Click to edit the path',
    });
    this.addressInput = el('input.address-input', {
      type: 'text',
      spellcheck: 'false',
      hidden: true,
      onkeydown: (e) => this.onAddressKey(e),
      onblur: () => this.endEditAddress(false),
    });
    this.addressBar.append(this.crumbs, this.addressFill, this.addressInput);
    bar.append(this.addressBar);

    /* --- search --------------------------------------------------------- */
    this.searchBox = el('div.search-box.glass.glass-control');
    this.searchInput = el('input', {
      type: 'text',
      placeholder: 'Search',
      spellcheck: 'false',
      oninput: () => this.onSearchInput(),
      onkeydown: (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          this.clearSearch();
        } else if (e.key === 'Enter') {
          this.handlers.search(this.searchInput.value, { deep: true });
        }
      },
    });
    this.searchBox.append(
      this.searchInput,
      el('button.icon-button.search-clear', {
        type: 'button', 'aria-label': 'Clear search', html: iconHTML('close'),
        onclick: () => this.clearSearch(),
      }),
      el('span.search-icon', { html: iconHTML('search') })
    );
    bar.append(this.searchBox);
  }

  renderAddress() {
    const tab = store.activeTab;
    if (!tab) return;

    clear(this.crumbs);
    this.searchInput.placeholder = `Search ${displayName(tab.path)}`;

    const crumb = (name, path, image) => el('button.crumb', {
      type: 'button',
      onclick: () => this.handlers.navigate(path),
      oncontextmenu: (e) => { e.preventDefault(); this.handlers.crumbContextMenu(e, path); },
    }, image ? el('img', { src: image, alt: '' }) : null, el('span', { text: name }));

    const separator = (path) => el('button.crumb-sep', {
      type: 'button',
      'aria-label': 'Show subfolders',
      html: iconHTML('chevronRight'),
      onclick: (e) => this.handlers.crumbDropdown(e.currentTarget, path),
    });

    // Home and This PC are single, iconic crumbs.
    if (isVirtual(tab.path)) {
      const image = tab.path === HOME_PATH ? 'folders/explorer' : 'devices/computercase';
      this.crumbs.append(crumb(displayName(tab.path), tab.path, packIcon(image, 32)), separator(tab.path));
      this.updateNavButtons();
      return;
    }

    // Root crumb, then each path segment.
    const home = store.env.home;
    let segments = pathSegments(tab.path);
    let rootLabel = store.env.platform === 'darwin' ? 'Macintosh HD' : 'File System';
    let rootPath = '/';
    let rootImage = packIcon('devices/drives/windows', 32);

    /** Re-base the trail on `base`, so only what's below it is shown. */
    const rebase = (base) => {
      const rest = tab.path === base ? '' : tab.path.slice(base.length + 1);
      segments = rest ? pathSegments(rest).map((s) => ({ name: s.name, path: base + s.path })) : [];
    };

    // A registered root (a cloud provider) wins: nobody wants to see
    // "Library › CloudStorage › GoogleDrive-me@gmail.com" in an address bar.
    const cloudRoot = rootFor(tab.path);
    if (cloudRoot) {
      rootLabel = cloudRoot.label;
      rootPath = cloudRoot.path;
      rootImage = cloudRoot.icon || packIcon(cloudRoot.fallbackIcon || 'folders/onedrive', 32);
      rebase(cloudRoot.path);
    } else if (home && (tab.path === home || tab.path.startsWith(home + '/'))) {
      // Otherwise paths inside the user's home collapse to a "Home" root.
      rootLabel = store.env.userName || 'Home';
      rootPath = home;
      rootImage = packIcon('folders/user', 32);
      rebase(home);
    }

    this.crumbs.append(crumb(rootLabel, rootPath, rootImage), separator(rootPath));
    for (const segment of segments) {
      this.crumbs.append(crumb(segment.name, segment.path), separator(segment.path));
    }

    // Too many crumbs to fit: drop the leading ones behind a "«" overflow chip.
    requestAnimationFrame(() => this.collapseCrumbs());
    this.updateNavButtons();
  }

  /** Hide leading crumbs until the trail fits, mirroring Explorer's behaviour. */
  collapseCrumbs() {
    const available = this.crumbs.clientWidth;
    if (!available) return;

    for (const node of this.crumbs.children) node.hidden = false;
    this.crumbs.querySelector('.crumb-overflow')?.remove();
    if (this.crumbs.scrollWidth <= available) return;

    const overflow = el('button.crumb.crumb-overflow', {
      type: 'button',
      title: 'Show the full path',
      text: '«',
      onclick: () => this.beginEditAddress(),
    });
    this.crumbs.prepend(overflow);

    // Hide from the front (after the overflow chip) until it fits.
    const nodes = [...this.crumbs.children].slice(1);
    for (let i = 0; i < nodes.length - 2 && this.crumbs.scrollWidth > available; i++) {
      nodes[i].hidden = true;
    }
  }

  beginEditAddress() {
    const tab = store.activeTab;
    if (!tab || this.editingAddress) return;
    this.editingAddress = true;
    this.addressBar.dataset.editing = 'true';
    this.crumbs.hidden = true;
    this.addressFill.hidden = true;
    this.addressInput.hidden = false;
    this.addressInput.value = isVirtual(tab.path) ? '' : tab.path;
    this.addressInput.focus();
    this.addressInput.select();
  }

  endEditAddress(commit) {
    if (!this.editingAddress) return;
    const value = this.addressInput.value.trim();
    this.editingAddress = false;
    this.addressBar.dataset.editing = 'false';
    this.addressInput.hidden = true;
    this.crumbs.hidden = false;
    this.addressFill.hidden = false;
    if (commit && value) this.handlers.navigatePath(value);
  }

  onAddressKey(event) {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      this.endEditAddress(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.endEditAddress(false);
    }
  }

  focusAddress() {
    this.beginEditAddress();
  }

  /* ------------------------------------------------------------- search */

  onSearchInput() {
    const value = this.searchInput.value;
    this.searchBox.dataset.filled = value ? 'true' : 'false';
    this.debouncedSearch ||= debounce((v) => this.handlers.search(v, { deep: false }), 180);
    this.debouncedSearch(value);
  }

  clearSearch() {
    this.debouncedSearch?.cancel();
    this.searchInput.value = '';
    this.searchBox.dataset.filled = 'false';
    this.setSearchBusy(false);
    this.handlers.search('', { deep: false });
  }

  focusSearch() {
    this.searchInput.focus();
    this.searchInput.select();
  }

  setSearchBusy(busy) {
    this.searchBox.dataset.busy = busy ? 'true' : 'false';
  }

  updateNavButtons() {
    this.backButton.disabled = !store.canGoBack();
    this.forwardButton.disabled = !store.canGoForward();
    const tab = store.activeTab;
    this.upButton.disabled = !tab || isVirtual(tab.path) || tab.path === '/';
  }

  /* ========================================================= command bar */

  buildCommandBar() {
    const bar = this.nodes.commandbar;
    clear(bar);

    const button = (label, glyph, action, opts = {}) => {
      const node = el('button.bar-button', {
        type: 'button',
        title: opts.title || label,
        'aria-label': label,
        class: opts.class,
        onclick: action,
      });
      node.insertAdjacentHTML('beforeend', iconHTML(glyph));
      if (opts.showLabel) node.append(el('span.label', { text: label }));
      if (opts.chevron) node.insertAdjacentHTML('beforeend', `<span class="chevron">${iconHTML('chevronDown')}</span>`);
      return node;
    };

    const iconOnly = (label, glyph, action, extra = {}) => {
      const node = el('button.icon-button', {
        type: 'button', title: label, 'aria-label': label, html: iconHTML(glyph), onclick: action, ...extra,
      });
      return node;
    };

    this.newButton = button('New', 'newItem', (e) => this.handlers.newMenu(e.currentTarget),
      { showLabel: true, chevron: true, class: 'bar-button--new' });

    const mod = store.env.platform === 'darwin' ? '⌘' : 'Ctrl+';
    this.cutButton = iconOnly(`Cut (${mod}X)`, 'cut', () => this.handlers.command('cut'));
    this.copyButton = iconOnly(`Copy (${mod}C)`, 'copy', () => this.handlers.command('copy'));
    this.pasteButton = iconOnly(`Paste (${mod}V)`, 'paste', () => this.handlers.command('paste'));
    this.renameButton = iconOnly('Rename (F2)', 'rename', () => this.handlers.command('rename'));
    this.shareButton = iconOnly('Share', 'share', () => this.handlers.command('share'));
    this.deleteButton = iconOnly('Delete', 'delete', () => this.handlers.command('delete'));

    bar.append(
      this.newButton,
      el('div.bar-separator'),
      this.cutButton, this.copyButton, this.pasteButton,
      this.renameButton, this.shareButton, this.deleteButton,
      el('div.bar-separator'),
      (this.sortButton = button('Sort', 'sort', (e) => this.handlers.sortMenu(e.currentTarget), { showLabel: true, chevron: true, class: 'collapsible' })),
      (this.viewButton = button('View', 'view', (e) => this.handlers.viewMenu(e.currentTarget), { showLabel: true, chevron: true })),
      (this.filterButton = button('Filter', 'filter', (e) => this.handlers.filterMenu(e.currentTarget), { showLabel: true, chevron: true, class: 'collapsible' })),
      iconOnly('See more', 'ellipsis', (e) => this.handlers.overflowMenu(e.currentTarget)),
      el('div.spacer')
    );

    this.detailsToggle = button('Details', 'detailsPane', () => this.handlers.command('toggle:details'),
      { showLabel: true, class: 'collapsible' });
    bar.append(this.detailsToggle);
  }

  /** Enable/disable command-bar buttons for the current selection. */
  syncCommands() {
    const tab = store.activeTab;
    const count = tab ? tab.selection.size : 0;
    const virtual = !tab || isVirtual(tab.path);
    const home = tab?.path === HOME_PATH;
    const has = count > 0;

    this.cutButton.disabled = !has || virtual;
    this.copyButton.disabled = !has;
    this.pasteButton.disabled = virtual || !store.clipboard.paths.length;
    this.renameButton.disabled = count !== 1 || virtual;
    this.shareButton.disabled = !has;
    this.deleteButton.disabled = !has || virtual;
    this.newButton.disabled = virtual;
    this.sortButton.disabled = home;
    this.viewButton.disabled = home;
    this.filterButton.disabled = home;

    this.detailsToggle.setAttribute('aria-expanded', String(store.settings.detailsPane === true));
  }

  /* ========================================================== status bar */

  buildStatusBar() {
    const bar = this.nodes.statusbar;
    clear(bar);
    this.statusCount = el('div.status-item', { text: '' });
    this.statusSelection = el('div.status-item', { text: '' });
    this.statusSeparator = el('div.status-sep', { hidden: true });

    const views = el('div.status-views');
    this.statusDetails = el('button.icon-button', {
      type: 'button', title: 'Details view', 'aria-label': 'Details view',
      html: iconHTML('viewDetails'), onclick: () => this.handlers.setView('details'),
    });
    this.statusIcons = el('button.icon-button', {
      type: 'button', title: 'Large icons view', 'aria-label': 'Large icons view',
      html: iconHTML('viewIconsMedium'), onclick: () => this.handlers.setView('icons-large'),
    });
    views.append(this.statusDetails, this.statusIcons);

    bar.append(this.statusCount, this.statusSeparator, this.statusSelection, views);
  }

  renderStatus() {
    const tab = store.activeTab;
    if (!tab) return;

    const total = Number.isFinite(tab.visibleCount) ? tab.visibleCount : tab.entries.length;
    this.statusCount.textContent = pluralItems(total);

    const selected = store.selectedEntries(tab);
    if (selected.length) {
      const bytes = selected.reduce((sum, e) => sum + (e.isDir ? 0 : e.size), 0);
      const size = bytes > 0 ? `  ${formatSize(bytes)}` : '';
      this.statusSelection.textContent = `${pluralItems(selected.length, 'selected')}${size}`;
      this.statusSelection.hidden = false;
      this.statusSeparator.hidden = false;
    } else {
      this.statusSelection.hidden = true;
      this.statusSeparator.hidden = true;
    }

    const mode = store.settings.viewMode || 'details';
    this.statusDetails.dataset.active = String(mode === 'details');
    this.statusIcons.dataset.active = String(mode.startsWith('icons'));
    const home = tab.path === HOME_PATH;
    this.statusDetails.disabled = home;
    this.statusIcons.disabled = home;
  }
}
