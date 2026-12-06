/**
 * The file list: rendering, selection, keyboard navigation, inline rename,
 * marquee selection, sorting, grouping and drag-and-drop.
 *
 * All seven view modes share one `.item` element and one interaction model;
 * only layout differs, driven by `data-view` on the container.
 */

import { el, clear, $, formatSize, formatDate, compareNames, clamp, stem } from './util.js';
import { iconFor, kindOf, familyOf, packIcon } from './fileicons.js';
import { icon, iconHTML } from './glyphs.js';
import { store, displayName } from './state.js';
import { VirtualList } from './virtual.js';

/** Row/cell metrics per view mode, matching the CSS. */
const LAYOUT = {
  details: { rowHeight: 30, columns: 1, iconSize: 32 },
  // List flows down then wraps into a new column, so it can't be windowed.
  list: { rowHeight: 25, columns: 1, iconSize: 32, wrap: true },
  tiles: { rowHeight: 68, columns: 0, cellWidth: 264, iconSize: 64 },
  content: { rowHeight: 62, columns: 1, iconSize: 32 },
  'icons-small': { rowHeight: 88, columns: 0, cellWidth: 100, iconSize: 32 },
  'icons-medium': { rowHeight: 112, columns: 0, cellWidth: 116, iconSize: 64 },
  'icons-large': { rowHeight: 152, columns: 0, cellWidth: 148, iconSize: 128 },
  'icons-xlarge': { rowHeight: 214, columns: 0, cellWidth: 200, iconSize: 256 },
};

/** Columns available in details view, in Explorer's default order. */
const COLUMNS = [
  { key: 'name', label: 'Name', width: 300, min: 120 },
  { key: 'dateModified', label: 'Date modified', width: 170, min: 100 },
  { key: 'type', label: 'Type', width: 130, min: 80 },
  { key: 'size', label: 'Size', width: 100, min: 70, align: 'right' },
];

export class FileView {
  /**
   * @param {HTMLElement} root  the `.content` element
   * @param {object} handlers   navigation and command callbacks supplied by app.js
   */
  constructor(root, handlers) {
    this.root = root;
    this.handlers = handlers;

    this.columnsHost = el('div.columns', { role: 'row' });
    this.scroller = el('div.content-scroll.scroll', { tabindex: '0', role: 'grid' });
    this.itemsHost = el('div.items');
    this.scroller.append(this.itemsHost);
    this.root.append(this.columnsHost, this.scroller);

    this.virtual = new VirtualList(this.scroller, this.itemsHost);
    /** Entries in display order — what selection and keyboard nav walk. */
    this.view = [];
    this.renaming = null;
    this.marquee = null;
    /** Type-ahead buffer, as in Explorer: typing "rep" jumps to "report.docx". */
    this.typeAhead = { text: '', at: 0 };
    this.thumbObserver = null;

    // Let the virtualiser ask for a fresh column count when the pane resizes.
    this.virtual.onResize = () => this.layoutFor(store.settings.viewMode || 'details').columns;

    this.bindEvents();
    this.setupThumbnails();
  }

  /* ================================================================ data */

  /** Recompute the ordered, filtered, grouped view and repaint. */
  render() {
    const tab = store.activeTab;
    if (!tab) return;

    const settings = store.settings;
    const mode = settings.viewMode || 'details';

    this.root.dataset.view = mode;
    this.itemsHost.dataset.view = mode;
    this.columnsHost.hidden = mode !== 'details';

    if (tab.error) return this.renderError(tab);

    this.view = this.order(tab.entries, settings);
    tab.visibleCount = this.view.length;
    this.renderColumns(settings);

    if (!this.view.length) return this.renderEmpty(tab);
    this.itemsHost.hidden = false;
    this.root.querySelector('.error-state')?.remove();
    this.root.querySelector('.empty-state')?.remove();

    const layout = this.layoutFor(mode);
    this.virtual.setItems(this.view, layout, (entry, index) => this.renderItem(entry, index, mode, settings));
    this.scroller.scrollTop = tab.scrollTop || 0;
  }

  /** Column count for grid modes depends on the current width. */
  layoutFor(mode) {
    const spec = LAYOUT[mode] || LAYOUT.details;
    if (spec.columns) return { rowHeight: spec.rowHeight, columns: spec.columns, wrap: !!spec.wrap };
    const available = this.scroller.clientWidth - 24;
    const columns = Math.max(1, Math.floor(available / spec.cellWidth));
    return { rowHeight: spec.rowHeight, columns, wrap: !!spec.wrap };
  }

  /**
   * Sort + filter + group.
   * Explorer always floats folders above files, regardless of the sort key,
   * and reverses only within each band when sorting descending.
   */
  order(entries, settings) {
    const query = store.activeTab.query?.trim().toLowerCase();
    let list = entries;

    if (query && !store.activeTab.searching) {
      // Local filter (the recursive search path replaces `entries` instead).
      list = list.filter((e) => e.name.toLowerCase().includes(query));
    }

    const filter = settings.filter || 'all';
    if (filter !== 'all') {
      list = list.filter((entry) => {
        const family = familyOf(entry);
        if (filter === 'folders') return entry.isDir;
        if (filter === 'documents') return family === 'document' || family === 'text';
        return family === filter;
      });
    }

    const key = settings.sortKey || 'name';
    const dir = settings.sortDir === 'desc' ? -1 : 1;

    const compare = (a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      let result = 0;
      switch (key) {
        case 'size': result = a.size - b.size; break;
        case 'type': result = compareNames(kindOf(a), kindOf(b)); break;
        case 'dateModified': result = a.mtime - b.mtime; break;
        case 'dateCreated': result = a.birthtime - b.birthtime; break;
        case 'dateAccessed': result = a.atime - b.atime; break;
        default: result = 0;
      }
      // Name is the tiebreaker for every other key, matching Explorer.
      if (result === 0) result = compareNames(a.name, b.name);
      return result * dir;
    };

    return [...list].sort(compare);
  }

  /* ============================================================ rendering */

  renderColumns(settings) {
    if (settings.viewMode !== 'details') return;
    clear(this.columnsHost);

    const widths = settings.columns || {};
    for (const spec of COLUMNS) {
      const width = widths[spec.key] ?? spec.width;
      const node = el('div.column', {
        role: 'columnheader',
        style: { width: `${width}px` },
        dataset: {
          key: spec.key,
          ...(settings.sortKey === spec.key ? { sorted: settings.sortDir } : {}),
          ...(spec.align ? { align: spec.align } : {}),
        },
      });
      node.append(el('span', { text: spec.label }));
      if (settings.sortKey === spec.key) {
        node.append(el('span.sort-arrow', { html: iconHTML(settings.sortDir === 'desc' ? 'chevronDown' : 'chevronUp') }));
      }
      node.append(el('div.column-resize', { dataset: { key: spec.key } }));
      this.columnsHost.append(node);
    }
  }

  renderItem(entry, index, mode, settings) {
    const tab = store.activeTab;
    const spec = LAYOUT[mode] || LAYOUT.details;

    const node = el('div.item', {
      role: 'row',
      draggable: 'true',
      dataset: {
        path: entry.path,
        index: String(index),
        ...(tab.selection.has(entry.path) ? { selected: 'true' } : {}),
        ...(tab.focused === entry.path ? { focused: 'true' } : {}),
        ...(entry.hidden ? { hidden: 'true' } : {}),
        ...(store.clipboard.cut && store.clipboard.paths.includes(entry.path) ? { cut: 'true' } : {}),
        ...(entry.isDir ? { dir: 'true' } : {}),
      },
    });

    const iconBox = el('div.item-icon');
    const img = el('img', {
      src: iconFor(entry, spec.iconSize),
      alt: '',
      loading: 'lazy',
      decoding: 'async',
    });
    iconBox.append(img);

    // Symlinks get Windows' shortcut arrow in the corner.
    if (entry.isLink) {
      iconBox.append(el('img.item-emblem', { src: packIcon('emblems/shortcutsmall', 32), alt: '' }));
    }

    // Larger views get a real thumbnail, fetched lazily as the row scrolls in.
    if (spec.iconSize >= 64 && this.canThumbnail(entry)) {
      node.dataset.thumb = 'pending';
      this.thumbObserver?.observe(node);
    }
    node.append(iconBox);

    const name = settings.showExtensions === false && !entry.isDir ? stem(entry.name) : entry.name;

    switch (mode) {
      case 'details': {
        const widths = settings.columns || {};
        const cells = [
          el('div.cell.cell--name', { style: { width: `${widths.name ?? 300}px` } }, el('span.item-name', { text: name })),
          el('div.cell', { style: { width: `${widths.dateModified ?? 170}px` }, text: formatDate(entry.mtime) }),
          el('div.cell', { style: { width: `${widths.type ?? 130}px` }, text: kindOf(entry) }),
          el('div.cell', {
            style: { width: `${widths.size ?? 100}px` },
            dataset: { align: 'right' },
            text: entry.isDir ? '' : formatSize(entry.size),
          }),
        ];
        // The icon lives inside the name cell so it clips with the column.
        cells[0].prepend(iconBox);
        node.append(...cells);
        break;
      }

      case 'tiles': {
        const text = el('div.tile-text');
        text.append(
          el('div.item-name', { text: name }),
          el('div.tile-sub', { text: kindOf(entry) }),
          el('div.tile-sub', { text: entry.isDir ? '' : formatSize(entry.size) })
        );
        node.append(text);
        break;
      }

      case 'content': {
        const main = el('div.content-main');
        main.append(
          el('div.item-name', { text: name }),
          el('div.content-sub', { text: `${kindOf(entry)}${entry.isDir ? '' : ' · ' + formatSize(entry.size)}` })
        );
        node.append(main, el('div.content-meta', { text: formatDate(entry.mtime) }));
        break;
      }

      default:
        node.append(el('span.item-name', { text: name, title: entry.name }));
    }

    return node;
  }

  renderEmpty(tab) {
    this.itemsHost.hidden = true;
    this.root.querySelector('.empty-state')?.remove();
    const message = tab.query
      ? { title: `No items match "${tab.query}".`, detail: 'Try a different search term, or search a different folder.' }
      : { title: 'This folder is empty.', detail: '' };
    this.root.append(el('div.empty-state', {},
      el('img', { src: packIcon('folders/folder', 256), alt: '' }),
      el('div.title', { text: message.title }),
      message.detail ? el('div.detail', { text: message.detail }) : null
    ));
  }

  renderError(tab) {
    this.itemsHost.hidden = true;
    clear(this.columnsHost);
    this.root.querySelector('.error-state')?.remove();
    this.root.querySelector('.empty-state')?.remove();

    // macOS keeps ~/.Trash — and Desktop, Documents, Downloads — behind Full
    // Disk Access, so readdir comes back EPERM no matter how many times it is
    // retried. The only cure is a trip to System Settings; offer the trip
    // rather than a "Try again" button that is guaranteed to fail again.
    const denied = tab.errorCode === 'EPERM' || tab.errorCode === 'EACCES';
    // In the browser the same errno means something else entirely: the grant on
    // this folder lapsed, and one click renews it. Offer that click, not a trip
    // to System Settings the page can't make anyway.
    const needsReconnect = denied && store.env.web;
    const needsFullDisk = denied && !needsReconnect && store.env.platform === 'darwin';

    const actions = el('div.error-actions');
    if (needsReconnect) {
      actions.append(el('button.error-primary', {
        type: 'button',
        text: 'Reconnect…',
        onclick: () => window.explorer.requestAccess?.(),
      }));
    }
    if (needsFullDisk) {
      actions.append(el('button.error-primary', {
        type: 'button',
        text: 'Open Full Disk Access…',
        onclick: () => window.explorer.macos?.openFullDiskAccess?.(),
      }));
    }
    actions.append(el('button', {
      type: 'button',
      text: 'Try again',
      onclick: () => this.handlers.navigate(tab.path, { replace: true }),
    }));

    this.root.append(el('div.error-state', {},
      el('img', { src: packIcon('emblems/deny', 256), alt: '' }),
      el('div.message', {
        text: needsFullDisk
          ? `macOS keeps ${displayName(tab.path)} behind Full Disk Access.`
          : tab.error,
      }),
      needsFullDisk
        ? el('div.detail', { text: 'Switch on File Explorer under Privacy & Security → Full Disk Access, then reopen the app. macOS quits it when the switch flips.' })
        : needsReconnect
          ? el('div.detail', { text: 'Your browser asks again each session before a page may read a folder. Reconnecting takes one click and doesn’t lose anything.' })
          : null,
      actions
    ));
  }

  /* =========================================================== thumbnails */

  canThumbnail(entry) {
    const family = familyOf(entry);
    return family === 'image' || family === 'video' || entry.ext === 'pdf';
  }

  /**
   * Thumbnails are fetched only for rows that actually reach the viewport,
   * which keeps a folder of 3,000 photos from issuing 3,000 IPC calls at once.
   */
  setupThumbnails() {
    this.thumbObserver = new IntersectionObserver((entries) => {
      for (const record of entries) {
        if (!record.isIntersecting) continue;
        const node = record.target;
        this.thumbObserver.unobserve(node);
        if (node.dataset.thumb !== 'pending') continue;
        node.dataset.thumb = 'loading';
        this.loadThumbnail(node);
      }
    }, { root: this.scroller, rootMargin: '200px' });
  }

  async loadThumbnail(node) {
    const path = node.dataset.path;
    try {
      const result = await window.explorer.thumbnail(path, 256);
      if (!result?.thumb || !node.isConnected) return;
      const box = node.querySelector('.item-icon');
      const img = box?.querySelector('img:not(.item-emblem)');
      if (!img) return;
      img.src = result.thumb.url;
      box.dataset.thumb = 'true';
      node.dataset.thumb = 'done';
    } catch {
      node.dataset.thumb = 'failed';
    }
  }

  /* ========================================================== interaction */

  bindEvents() {
    this.scroller.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.scroller.addEventListener('dblclick', (e) => this.onDoubleClick(e));
    this.scroller.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    this.scroller.addEventListener('keydown', (e) => this.onKeyDown(e));
    this.scroller.addEventListener('scroll', () => {
      const tab = store.activeTab;
      if (tab) tab.scrollTop = this.scroller.scrollTop;
    }, { passive: true });

    this.columnsHost.addEventListener('click', (e) => this.onColumnClick(e));
    this.columnsHost.addEventListener('pointerdown', (e) => this.onColumnResize(e));

    this.bindDragAndDrop();
  }

  itemAt(target) {
    return target.closest?.('.item') || null;
  }

  entryAt(node) {
    return node ? this.view.find((e) => e.path === node.dataset.path) : null;
  }

  onPointerDown(event) {
    if (event.button === 2) return; // right-click handled by contextmenu
    if (this.renaming) this.commitRename();

    const node = this.itemAt(event.target);
    const tab = store.activeTab;
    if (!tab) return;

    if (!node) {
      // Empty space: begin a marquee unless a modifier says "add to selection".
      if (!event.shiftKey && !event.metaKey && !event.ctrlKey) store.clearSelection(tab);
      this.startMarquee(event);
      this.scroller.focus();
      return;
    }

    const path = node.dataset.path;
    const index = Number(node.dataset.index);

    if (event.shiftKey && tab.anchor != null) {
      const anchorIndex = this.view.findIndex((e) => e.path === tab.anchor);
      const [from, to] = anchorIndex < index ? [anchorIndex, index] : [index, anchorIndex];
      const range = this.view.slice(from, to + 1).map((e) => e.path);
      store.setSelection(tab, range, { focused: path });
    } else if (event.metaKey || event.ctrlKey) {
      store.toggleSelection(tab, path);
    } else if (!tab.selection.has(path)) {
      store.setSelection(tab, [path], { anchor: path, focused: path });
    } else {
      // Clicking an already-selected item keeps the selection so it can be
      // dragged; a plain click without a drag collapses it on pointerup.
      tab.focused = path;
      const collapse = (e) => {
        if (!e.shiftKey && !e.metaKey && !e.ctrlKey && this.itemAt(e.target) === node) {
          store.setSelection(tab, [path], { anchor: path, focused: path });
        }
      };
      this.scroller.addEventListener('pointerup', collapse, { once: true });
    }
    this.scroller.focus();
  }

  onDoubleClick(event) {
    const node = this.itemAt(event.target);
    if (!node) return;
    const entry = this.entryAt(node);
    if (entry) this.handlers.activate(entry);
  }

  onContextMenu(event) {
    event.preventDefault();
    const node = this.itemAt(event.target);
    const tab = store.activeTab;
    if (!tab) return;

    if (node) {
      const path = node.dataset.path;
      if (!tab.selection.has(path)) {
        store.setSelection(tab, [path], { anchor: path, focused: path });
      }
      this.handlers.itemContextMenu(event, store.selectedEntries(tab));
    } else {
      store.clearSelection(tab);
      this.handlers.backgroundContextMenu(event);
    }
  }

  /* -------------------------------------------------------- keyboard nav */

  onKeyDown(event) {
    const tab = store.activeTab;
    if (!tab || this.renaming) return;

    const layout = this.layoutFor(store.settings.viewMode || 'details');
    const columns = layout.columns;
    const current = tab.focused ? this.view.findIndex((e) => e.path === tab.focused) : -1;

    const moveTo = (index, extend) => {
      const clamped = clamp(index, 0, this.view.length - 1);
      const entry = this.view[clamped];
      if (!entry) return;
      if (extend && tab.anchor != null) {
        const anchorIndex = this.view.findIndex((e) => e.path === tab.anchor);
        const [from, to] = anchorIndex < clamped ? [anchorIndex, clamped] : [clamped, anchorIndex];
        store.setSelection(tab, this.view.slice(from, to + 1).map((e) => e.path), { focused: entry.path });
      } else {
        store.setSelection(tab, [entry.path], { anchor: entry.path, focused: entry.path });
      }
      this.virtual.scrollToIndex(clamped);
    };

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        return moveTo(current < 0 ? 0 : current + columns, event.shiftKey);
      case 'ArrowUp':
        event.preventDefault();
        return moveTo(current < 0 ? 0 : current - columns, event.shiftKey);
      case 'ArrowRight':
        if (columns === 1) return;
        event.preventDefault();
        return moveTo(current + 1, event.shiftKey);
      case 'ArrowLeft':
        if (columns === 1) return;
        event.preventDefault();
        return moveTo(current - 1, event.shiftKey);
      case 'Home':
        event.preventDefault();
        return moveTo(0, event.shiftKey);
      case 'End':
        event.preventDefault();
        return moveTo(this.view.length - 1, event.shiftKey);
      case 'PageDown': {
        event.preventDefault();
        const page = Math.floor(this.scroller.clientHeight / layout.rowHeight) * columns;
        return moveTo((current < 0 ? 0 : current) + page, event.shiftKey);
      }
      case 'PageUp': {
        event.preventDefault();
        const page = Math.floor(this.scroller.clientHeight / layout.rowHeight) * columns;
        return moveTo((current < 0 ? 0 : current) - page, event.shiftKey);
      }
      case 'Enter': {
        event.preventDefault();
        const selected = store.selectedEntries(tab);
        if (selected.length) this.handlers.activate(selected[0]);
        return;
      }
      case ' ':
        // Space is Quick Look on macOS; muscle memory we deliberately honour.
        event.preventDefault();
        return this.handlers.quickLook?.();
      case 'Escape':
        store.clearSelection(tab);
        return;
      default:
        this.handleTypeAhead(event);
    }
  }

  /** Explorer's type-ahead: letters jump to the next matching name. */
  handleTypeAhead(event) {
    if (event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey) return;
    const now = Date.now();
    // A pause longer than a second starts a new search string.
    this.typeAhead.text = now - this.typeAhead.at > 1000 ? event.key : this.typeAhead.text + event.key;
    this.typeAhead.at = now;

    const needle = this.typeAhead.text.toLowerCase();
    const tab = store.activeTab;
    const from = tab.focused ? this.view.findIndex((e) => e.path === tab.focused) : -1;
    // Repeating one letter cycles through matches instead of re-matching the same row.
    const start = this.typeAhead.text.length === 1 ? from + 1 : from < 0 ? 0 : from;

    for (let i = 0; i < this.view.length; i++) {
      const index = (start + i + this.view.length) % this.view.length;
      if (this.view[index].name.toLowerCase().startsWith(needle)) {
        const entry = this.view[index];
        store.setSelection(tab, [entry.path], { anchor: entry.path, focused: entry.path });
        this.virtual.scrollToIndex(index);
        return;
      }
    }
  }

  /* ------------------------------------------------------------- marquee */

  startMarquee(event) {
    const startX = event.clientX;
    const startY = event.clientY;
    const bounds = this.scroller.getBoundingClientRect();
    const baseSelection = event.shiftKey || event.metaKey || event.ctrlKey
      ? new Set(store.activeTab.selection)
      : new Set();

    let box = null;
    let moved = false;

    const onMove = (e) => {
      if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) < 4) return;
      if (!moved) {
        moved = true;
        box = el('div.marquee');
        this.scroller.append(box);
      }

      const scrollTop = this.scroller.scrollTop;
      const left = Math.min(startX, e.clientX) - bounds.left;
      const top = Math.min(startY, e.clientY) - bounds.top + scrollTop;
      const width = Math.abs(e.clientX - startX);
      const height = Math.abs(e.clientY - startY);
      Object.assign(box.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });

      // Hit-test only rendered rows; virtualised rows outside the viewport
      // cannot intersect a rectangle the user can see.
      const rect = { left: left, top: top, right: left + width, bottom: top + height };
      const hits = new Set(baseSelection);
      for (const node of this.itemsHost.children) {
        if (!node.dataset?.path) continue;
        const r = node.getBoundingClientRect();
        const nodeRect = {
          left: r.left - bounds.left,
          top: r.top - bounds.top + scrollTop,
          right: r.right - bounds.left,
          bottom: r.bottom - bounds.top + scrollTop,
        };
        const intersects = !(nodeRect.right < rect.left || nodeRect.left > rect.right ||
                             nodeRect.bottom < rect.top || nodeRect.top > rect.bottom);
        if (intersects) hits.add(node.dataset.path);
      }
      store.setSelection(store.activeTab, [...hits]);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      box?.remove();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  /* -------------------------------------------------------------- rename */

  /** Start inline rename on the focused item. */
  beginRename(path = store.activeTab?.focused) {
    if (!path) return;
    const index = this.view.findIndex((e) => e.path === path);
    if (index < 0) return;
    this.virtual.scrollToIndex(index);

    const node = this.virtual.nodeFor(index) || this.itemsHost.querySelector(`[data-path="${CSS.escape(path)}"]`);
    const label = node?.querySelector('.item-name');
    if (!label) return;

    const entry = this.view[index];
    const input = el('input.item-rename', { type: 'text', value: entry.name, spellcheck: 'false' });
    label.replaceWith(input);
    this.renaming = { path, input, label, entry };

    input.focus();
    // Explorer selects the stem only, so typing replaces the name but keeps ".txt".
    const dot = entry.isDir ? -1 : entry.name.lastIndexOf('.');
    input.setSelectionRange(0, dot > 0 ? dot : entry.name.length);

    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); this.commitRename(); }
      else if (e.key === 'Escape') { e.preventDefault(); this.cancelRename(); }
    });
    input.addEventListener('blur', () => this.commitRename());
  }

  cancelRename() {
    if (!this.renaming) return;
    const { input, label } = this.renaming;
    this.renaming = null;
    input.replaceWith(label);
  }

  commitRename() {
    if (!this.renaming) return;
    const { input, label, entry } = this.renaming;
    const name = input.value.trim();
    this.renaming = null;
    input.replaceWith(label);
    if (name && name !== entry.name) this.handlers.rename(entry, name);
  }

  /* --------------------------------------------------------------- sort */

  onColumnClick(event) {
    if (event.target.closest('.column-resize')) return;
    const column = event.target.closest('.column');
    if (!column) return;
    const key = column.dataset.key;
    const settings = store.settings;
    const dir = settings.sortKey === key && settings.sortDir === 'asc' ? 'desc' : 'asc';
    this.handlers.setSettings({ sortKey: key, sortDir: dir });
  }

  onColumnResize(event) {
    const handle = event.target.closest('.column-resize');
    if (!handle) return;
    event.preventDefault();

    const key = handle.dataset.key;
    const spec = COLUMNS.find((c) => c.key === key);
    const column = handle.closest('.column');
    const startX = event.clientX;
    const startWidth = column.getBoundingClientRect().width;

    const onMove = (e) => {
      const width = Math.max(spec.min, startWidth + (e.clientX - startX));
      column.style.width = `${width}px`;
      // Resize the matching body cells live rather than re-rendering per frame.
      const position = COLUMNS.findIndex((c) => c.key === key);
      for (const item of this.itemsHost.children) {
        const cell = item.children?.[position];
        if (cell?.classList.contains('cell')) cell.style.width = `${width}px`;
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      const width = parseFloat(column.style.width);
      this.handlers.setSettings({ columns: { ...store.settings.columns, [key]: width } });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  /* ------------------------------------------------------- drag and drop */

  bindDragAndDrop() {
    // Dragging out: hand the selection to the OS so other apps receive real files.
    this.scroller.addEventListener('dragstart', (event) => {
      const node = this.itemAt(event.target);
      if (!node) return;
      const tab = store.activeTab;
      const paths = tab.selection.has(node.dataset.path)
        ? [...tab.selection]
        : [node.dataset.path];
      event.preventDefault();
      window.explorer.startDrag(paths);
    });

    let dropTarget = null;
    const setDropTarget = (node) => {
      if (dropTarget === node) return;
      if (dropTarget) delete dropTarget.dataset.drop;
      dropTarget = node;
      if (dropTarget) dropTarget.dataset.drop = 'true';
    };

    this.scroller.addEventListener('dragover', (event) => {
      event.preventDefault();
      const node = this.itemAt(event.target);
      const isFolder = node?.dataset.dir === 'true';
      // Holding Alt copies instead of moves, matching Explorer's modifier.
      event.dataTransfer.dropEffect = event.altKey ? 'copy' : 'move';
      setDropTarget(isFolder ? node : null);
      this.root.dataset.drop = isFolder ? 'false' : 'true';
    });

    this.scroller.addEventListener('dragleave', (event) => {
      if (event.relatedTarget && this.root.contains(event.relatedTarget)) return;
      setDropTarget(null);
      delete this.root.dataset.drop;
    });

    this.scroller.addEventListener('drop', (event) => {
      event.preventDefault();
      const node = this.itemAt(event.target);
      const destination = node?.dataset.dir === 'true' ? node.dataset.path : store.activeTab.path;
      setDropTarget(null);
      delete this.root.dataset.drop;

      const paths = [...event.dataTransfer.files]
        .map((file) => window.explorer.pathForFile(file))
        .filter(Boolean);
      if (paths.length) {
        this.handlers.drop(paths, destination, event.altKey ? 'copy' : 'move');
      } else if (event.dataTransfer.items?.length) {
        // No OS paths: the browser gives out handles instead, and the drop has
        // to claim them before this handler yields.
        this.handlers.importDrop(event.dataTransfer, destination);
      }
    });
  }
}
