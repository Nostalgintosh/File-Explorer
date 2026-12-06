/**
 * Details pane and preview pane.
 *
 * The details pane's folder-size calculation streams: Explorer shows a running
 * total that ticks upward, and cancelling it when the selection changes matters
 * more than it sounds — otherwise clicking through a tree leaves a pile of
 * concurrent recursive walks running in the main process.
 */

import { el, clear, formatSize, formatBytes, formatDate, pluralItems } from './util.js';
import { iconFor, packIcon, kindOf, familyOf } from './fileicons.js';
import { icon } from './glyphs.js';
import { store, isVirtual, displayName } from './state.js';

export class DetailsPane {
  constructor(root) {
    this.root = root;
    this.scroll = el('div.pane-scroll.scroll');
    this.root.append(this.scroll);
    /** Cancel handle for the in-flight folder-size walk. */
    this.sizeJob = null;
    this.token = 0;
  }

  /** Re-render for the current selection. */
  update() {
    const tab = store.activeTab;
    if (!tab) return;

    // Abandon any running size calculation before starting a new render.
    this.sizeJob?.cancel();
    this.sizeJob = null;
    const token = ++this.token;

    const selected = store.selectedEntries(tab);
    clear(this.scroll);

    if (selected.length === 0) return this.renderFolderSummary(tab, token);
    if (selected.length > 1) return this.renderMulti(selected);
    return this.renderSingle(selected[0]);
  }

  /* --------------------------------------------------------- no selection */

  renderFolderSummary(tab, token) {
    const name = displayName(tab.path);
    const count = Number.isFinite(tab.visibleCount) ? tab.visibleCount : tab.entries.length;

    this.scroll.append(
      el('div.details-hero', {}, el('img.glyph', {
        src: isVirtual(tab.path) ? packIcon('folders/explorer', 256) : packIcon('folders/folder', 256),
        alt: '',
      })),
      el('h2.details-name', { text: `${name} (${pluralItems(count)})` }),
      el('div.details-hint', {},
        icon('info'),
        el('div', { text: 'Select a single file to get more information and share your content.' })
      )
    );

    if (!isVirtual(tab.path)) this.renderCapacity(tab.path, token);
  }

  async renderCapacity(path, token) {
    const result = await window.explorer.diskSpace(path);
    if (!result?.space || token !== this.token || store.activeTab?.path !== path) return;
    const { total, free } = result.space;
    const used = total - free;
    const low = free / total < 0.1;

    this.scroll.append(el('div.capacity', {},
      el('div.details-section-title', { text: 'Available space' }),
      el('div.capacity-meter', { dataset: low ? { low: 'true' } : {} },
        el('span', { style: { width: `${((used / total) * 100).toFixed(1)}%` } })),
      el('div.capacity-text', { text: `${formatSize(free)} free of ${formatSize(total)}` })
    ));
  }

  /* ------------------------------------------------------ multi selection */

  renderMulti(entries) {
    const bytes = entries.reduce((sum, e) => sum + (e.isDir ? 0 : e.size), 0);
    const folders = entries.filter((e) => e.isDir).length;
    const files = entries.length - folders;

    this.scroll.append(el('div.details-multi', {},
      el('div.count', { text: String(entries.length) }),
      el('div', { text: 'items selected' })
    ));

    const grid = el('dl.details-grid');
    const add = (label, value) => grid.append(el('dt', { text: label }), el('dd', { text: value }));
    if (folders) add('Folders', String(folders));
    if (files) add('Files', String(files));
    add('Size', formatSize(bytes));
    this.scroll.append(grid);
  }

  /* ----------------------------------------------------- single selection */

  renderSingle(entry) {
    const hero = el('div.details-hero', {}, el('img.glyph', { src: iconFor(entry, 256), alt: '' }));
    this.scroll.append(hero);

    // Replace the glyph with a real preview when one exists.
    if (['image', 'video', 'document'].includes(familyOf(entry))) {
      window.explorer.thumbnail(entry.path, 512).then((result) => {
        if (!result?.thumb || !hero.isConnected) return;
        const thumb = el('img.thumb', { src: result.thumb.url, alt: '' });
        thumb.onload = () => clear(hero).append(thumb);
      });
    }

    this.scroll.append(
      el('h2.details-name', { text: entry.name }),
      el('div.details-kind', { text: kindOf(entry) })
    );

    const grid = el('dl.details-grid');
    const add = (label, value) => {
      const dd = el('dd');
      if (value instanceof Node) dd.append(value);
      else dd.textContent = value;
      grid.append(el('dt', { text: label }), dd);
      return dd;
    };

    if (entry.isDir) {
      const sizeCell = add('Size', this.calculatingNode());
      this.startFolderSize(entry.path, sizeCell);
      const itemsCell = add('Contains', 'Counting…');
      window.explorer.childCount(entry.path).then((r) => {
        if (itemsCell.isConnected) itemsCell.textContent = r.count == null ? '—' : pluralItems(r.count);
      });
    } else {
      add('Size', `${formatSize(entry.size)} (${formatBytes(entry.size)})`);
    }

    add('Date modified', formatDate(entry.mtime));
    add('Date created', formatDate(entry.birthtime));
    add('Date accessed', formatDate(entry.atime));
    add('Location', entry.path.slice(0, entry.path.lastIndexOf('/')) || '/');

    if (entry.isLink) {
      const target = add('Target', 'Resolving…');
      window.explorer.linkTarget(entry.path).then((r) => {
        if (target.isConnected) target.textContent = r.target || 'Unavailable';
      });
    }

    this.scroll.append(el('div.details-section-title', { text: 'Properties' }), grid);
  }

  calculatingNode() {
    const node = el('span.details-calc');
    node.append(icon('spinner'), el('span', { text: 'Calculating…' }));
    return node;
  }

  /** Stream a recursive size into `cell`, replacing the spinner when done. */
  startFolderSize(path, cell) {
    this.sizeJob = window.explorer.folderSize(path, (progress) => {
      if (!cell.isConnected) {
        this.sizeJob?.cancel();
        return;
      }
      const label = progress.done
        ? `${formatSize(progress.bytes)}${progress.truncated ? ' (partial)' : ''}`
        : `${formatSize(progress.bytes)}…`;
      clear(cell).append(document.createTextNode(label));
    });
    this.sizeJob.promise.catch(() => {});
  }
}

/* ========================================================== preview pane */

export class PreviewPane {
  constructor(root) {
    this.root = root;
    this.root.append(el('div.pane-title', {}, el('span', { text: 'Preview' })));
    this.body = el('div.preview-body');
    this.root.append(this.body);
    this.token = 0;
  }

  update() {
    const tab = store.activeTab;
    const selected = tab ? store.selectedEntries(tab) : [];
    const token = ++this.token;
    clear(this.body);

    if (selected.length !== 1) {
      this.body.append(el('div.preview-empty', {},
        el('img', { src: packIcon('files/window', 256), alt: '' }),
        el('div', { text: selected.length ? 'Select a single file to preview it.' : 'Select a file to preview it.' })
      ));
      return;
    }

    const frame = el('div.preview-frame');
    this.body.append(frame);
    renderPreviewInto(frame, selected[0], () => token === this.token);
  }
}

/**
 * Shared preview renderer, used by both the preview pane and Quick Look.
 * @param {HTMLElement} frame
 * @param {object} entry
 * @param {() => boolean} stillCurrent  guard against a stale async result
 */
export async function renderPreviewInto(frame, entry, stillCurrent = () => true) {
  const family = familyOf(entry);

  if (entry.isDir) {
    frame.append(el('div.preview-empty', {},
      el('img', { src: packIcon('folders/folder', 256), alt: '' }),
      el('div', { text: entry.name })
    ));
    return;
  }

  // Electron can point an <img> straight at a file:// URL. A page can't, so the
  // web backend materialises the bytes and hands back a blob URL instead.
  const url = window.explorer.mediaURL
    ? (await window.explorer.mediaURL(entry.path)).url
    : fileURL(entry.path);
  if (!stillCurrent()) return;

  if (family === 'image') {
    frame.append(el('img', { src: url, alt: entry.name }));
    return;
  }

  if (family === 'video') {
    frame.append(el('video', { src: url, controls: true, preload: 'metadata' }));
    return;
  }

  if (family === 'audio') {
    frame.append(el('div.preview-empty', {},
      el('img', { src: iconFor(entry, 256), alt: '' }),
      el('div', { text: entry.name }),
      el('audio', { src: url, controls: true, style: { width: '92%' } })
    ));
    return;
  }

  if (entry.ext === 'pdf') {
    frame.append(el('iframe', {
      src: url,
      style: { width: '100%', height: '100%', border: 'none' },
      title: entry.name,
    }));
    return;
  }

  if (family === 'text' || family === 'code') {
    const result = await window.explorer.textPreview(entry.path, 256 * 1024);
    if (!stillCurrent()) return;
    if (result.ok) {
      frame.append(el('pre.preview-text', {
        text: result.text + (result.truncated ? '\n\n… truncated …' : ''),
      }));
      return;
    }
  }

  // Everything else: a large icon and the file's own metadata.
  frame.append(el('div.preview-empty', {},
    el('img', { src: iconFor(entry, 256), alt: '' }),
    el('div', { text: entry.name }),
    el('div', { text: `${kindOf(entry)} · ${formatSize(entry.size)}` })
  ));
}

/** Encode a path as a file:// URL that survives spaces and '#'. */
export function fileURL(path) {
  return 'file://' + path.split('/').map(encodeURIComponent).join('/');
}
