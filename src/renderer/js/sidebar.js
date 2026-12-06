/**
 * Navigation pane: Home, Gallery, pinned folders, cloud, This PC, Network.
 *
 * Folders expand in place into a lazily-loaded tree. Expansion state lives here
 * rather than in the store because it is purely presentational — reopening the
 * app should not restore a half-expanded tree.
 */

import { el, clear, formatSize } from './util.js';
import { icon, iconHTML } from './glyphs.js';
import { packIcon } from './fileicons.js';
import { store, HOME_PATH, THIS_PC_PATH } from './state.js';

/**
 * Cloud rows use the provider's own application icon, extracted at runtime to
 * an absolute path. When the client isn't installed we fall back to the bundled
 * Windows icon pack.
 */
function cloudIconURL(place) {
  if (place.icon) return 'file://' + place.icon.split('/').map(encodeURIComponent).join('/');
  return packIcon(place.fallbackIcon || 'folders/onedrive', 32);
}

export class Sidebar {
  /**
   * @param {HTMLElement} root
   * @param {{navigate:(p:string)=>void, contextMenu:(e:MouseEvent, item:object)=>void, drop:(paths:string[],dest:string,mode:string)=>void}} handlers
   */
  constructor(root, handlers) {
    this.root = root;
    this.handlers = handlers;
    this.scroll = el('div.sidebar-scroll.scroll');
    this.root.append(this.scroll);
    /** Expanded folder paths. */
    this.expanded = new Set();
    // In the browser, This PC *is* the list of folders the user connected, so
    // it starts open — collapsed, the pane would have nothing in it to click.
    if (store.sidebarModel?.addRoot) this.expanded.add(THIS_PC_PATH);
    /** path -> child entries, cached so re-expanding is instant. */
    this.children = new Map();
    this.bind();
  }

  bind() {
    this.scroll.addEventListener('click', (event) => {
      const chevron = event.target.closest('.nav-chevron');
      const item = event.target.closest('.nav-item');
      if (!item) return;

      if (chevron && chevron.dataset.leaf !== 'true') {
        event.stopPropagation();
        this.toggle(item.dataset.path);
        return;
      }
      if (item.dataset.kind === 'connect') {
        this.handlers.connectFolder();
        return;
      }
      const path = item.dataset.path;
      if (path) this.handlers.navigate(path);
    });

    this.scroll.addEventListener('contextmenu', (event) => {
      const item = event.target.closest('.nav-item');
      if (!item) return;
      event.preventDefault();
      this.handlers.contextMenu(event, {
        path: item.dataset.path,
        name: item.dataset.name,
        kind: item.dataset.kind,
      });
    });

    /* Dropping files onto a tree row moves them into that folder. */
    let dropRow = null;
    const setDrop = (row) => {
      if (dropRow === row) return;
      if (dropRow) delete dropRow.dataset.drop;
      dropRow = row;
      if (dropRow) dropRow.dataset.drop = 'true';
    };

    this.scroll.addEventListener('dragover', (event) => {
      const row = event.target.closest('.nav-item');
      if (!row?.dataset.path || row.dataset.path.startsWith('explorer://')) return setDrop(null);
      event.preventDefault();
      event.dataTransfer.dropEffect = event.altKey ? 'copy' : 'move';
      setDrop(row);
    });
    this.scroll.addEventListener('dragleave', (event) => {
      if (!this.scroll.contains(event.relatedTarget)) setDrop(null);
    });
    this.scroll.addEventListener('drop', (event) => {
      const row = event.target.closest('.nav-item');
      setDrop(null);
      if (!row?.dataset.path) return;
      event.preventDefault();
      const paths = [...event.dataTransfer.files].map((f) => window.explorer.pathForFile(f)).filter(Boolean);
      if (paths.length) this.handlers.drop(paths, row.dataset.path, event.altKey ? 'copy' : 'move');
      else if (event.dataTransfer.items?.length) this.handlers.importDrop(event.dataTransfer, row.dataset.path);
    });
  }

  /* ---------------------------------------------------------------- tree */

  async toggle(path) {
    if (this.expanded.has(path)) {
      this.expanded.delete(path);
    } else {
      this.expanded.add(path);
      if (!this.children.has(path)) {
        const result = await window.explorer.readDir(path);
        // Only folders appear in the tree, and only the first 200 of them —
        // a node_modules with 3,000 packages should not hang the sidebar.
        const dirs = (result.entries || []).filter((e) => e.isDir).slice(0, 200);
        this.children.set(path, dirs);
      }
    }
    this.render();
  }

  /* -------------------------------------------------------------- render */

  render() {
    const model = store.sidebarModel;
    if (!model) return;
    const current = store.activeTab?.path;
    clear(this.scroll);

    /* --- Home & Gallery ------------------------------------------------ */
    this.scroll.append(this.row({ name: 'Home', path: HOME_PATH, image: packIcon('folders/explorer', 32), leaf: true, current }));
    const gallery = model.quick.find((q) => q.name === 'Pictures')?.path || model.home;
    if (gallery) {
      this.scroll.append(this.row({ name: 'Gallery', path: gallery, image: packIcon('objects/picture', 32), leaf: true, current }));
    }

    this.scroll.append(el('div.nav-divider'));

    /* --- pinned / quick access ----------------------------------------- */
    for (const place of model.quick) {
      this.scroll.append(this.row({
        name: place.name,
        path: place.path,
        image: packIcon(place.icon, 32),
        pinned: true,
        current,
        kind: 'quick',
      }));
    }

    /* --- user's own pinned folders ------------------------------------- */
    const pinned = store.settings.pinned || [];
    for (const place of pinned) {
      this.scroll.append(this.row({
        name: place.name,
        path: place.path,
        image: packIcon(place.icon || 'folders/folder', 32),
        pinned: true,
        current,
        kind: 'pinned',
      }));
    }

    /* --- cloud storage -------------------------------------------------- */
    if (model.cloud.length) {
      this.scroll.append(el('div.nav-divider'));
      for (const place of model.cloud) {
        const row = this.row({
          name: place.name,
          path: place.path,
          image: cloudIconURL(place),
          current,
          kind: 'cloud',
        });
        // The account is the useful thing to see on hover, not the long
        // ~/Library/CloudStorage path it lives behind.
        if (place.account) row.title = `${place.name} — ${place.account}`;
        this.scroll.append(row);
        this.appendChildren(place.path, 1, current);
      }
    }

    this.scroll.append(el('div.nav-divider'));

    /* --- the user's home folder, expandable ---------------------------- */
    if (model.home) {
      this.scroll.append(this.row({
        name: model.userName,
        path: model.home,
        image: packIcon('folders/user', 32),
        current,
        kind: 'home',
      }));
      this.appendChildren(model.home, 1, current);
    }

    /* --- This PC ------------------------------------------------------- */
    this.scroll.append(this.row({
      name: 'This PC',
      path: THIS_PC_PATH,
      image: packIcon('devices/computercase', 32),
      leaf: false,
      current,
      kind: 'thispc',
      forceExpandable: true,
    }));

    if (this.expanded.has(THIS_PC_PATH)) {
      for (const drive of model.drives) {
        this.scroll.append(this.driveRow(drive, 1, current));
        this.appendChildren(drive.path, 2, current);
      }
      // Web only: a browser can't enumerate volumes, so connecting one is a
      // thing the user does, and the navigation pane is where they'd look.
      if (model.addRoot) {
        this.scroll.append(this.row({
          name: model.addRoot.label,
          path: 'explorer://connect',
          image: packIcon('folders/folder', 32),
          depth: 1,
          leaf: true,
          current,
          kind: 'connect',
        }));
      }
    }

    /* --- Network ------------------------------------------------------- */
    if (model.network.length) {
      this.scroll.append(this.row({
        name: 'Network',
        path: model.network[0].path,
        image: packIcon('folders/network', 32),
        current,
        kind: 'network',
      }));
      for (const share of model.network) {
        this.scroll.append(this.row({
          name: share.name,
          path: share.path,
          image: packIcon(share.icon, 32),
          depth: 1,
          current,
        }));
      }
    }

    /* --- Recycle Bin --------------------------------------------------- */
    if (!model.trash) return;
    this.scroll.append(el('div.nav-divider'));
    this.scroll.append(this.row({
      name: 'Recycle Bin',
      path: model.trash,
      image: packIcon('objects/recyclebinempty', 32),
      leaf: true,
      current,
      kind: 'trash',
    }));
  }

  /** Recursively emit expanded descendants of `path`. */
  appendChildren(path, depth, current) {
    if (!this.expanded.has(path)) return;
    const kids = this.children.get(path) || [];
    for (const child of kids) {
      this.scroll.append(this.row({
        name: child.name,
        path: child.path,
        image: packIcon(child.name.toLowerCase() === 'desktop' ? 'folders/desktop' : 'folders/folder', 32),
        depth,
        current,
      }));
      this.appendChildren(child.path, depth + 1, current);
    }
  }

  row({ name, path, image, depth = 0, leaf = false, pinned = false, current, kind, forceExpandable = false }) {
    const expandable = forceExpandable || (!leaf && !path.startsWith('explorer://'));
    const node = el('div.nav-item', {
      role: 'treeitem',
      tabindex: '-1',
      title: path.startsWith('explorer://') ? name : path,
      style: { '--depth': String(depth) },
      dataset: {
        path,
        name,
        ...(kind ? { kind } : {}),
        ...(current === path ? { selected: 'true' } : {}),
        ...(this.expanded.has(path) ? { expanded: 'true' } : {}),
      },
    });

    const chevron = el('span.nav-chevron', {
      html: iconHTML('chevronRight'),
      dataset: expandable ? {} : { leaf: 'true' },
    });
    node.append(chevron);
    node.append(el('img.nav-icon', { src: image, alt: '' }));
    node.append(el('span.nav-label', { text: name }));

    if (pinned) {
      node.append(el('span.nav-pin', { html: iconHTML('pinFilled'), title: 'Pinned' }));
    }
    return node;
  }

  /** Drive rows carry a capacity meter under the label. */
  driveRow(drive, depth, current) {
    const node = this.row({
      name: drive.name,
      path: drive.path,
      image: packIcon(drive.icon, 32),
      depth,
      current,
      kind: 'drive',
    });

    if (drive.total) {
      const used = drive.total - drive.free;
      const ratio = used / drive.total;
      const low = drive.free / drive.total < 0.1;

      node.querySelector('.nav-label').replaceWith(
        el('div.nav-drive', {},
          el('span.nav-label', { text: drive.name }),
          el('div.nav-drive-meter', { dataset: low ? { low: 'true' } : {} },
            el('span', { style: { width: `${(ratio * 100).toFixed(1)}%` } })),
          el('span.nav-drive-sub', { text: `${formatSize(drive.free)} free of ${formatSize(drive.total)}` })
        )
      );
      node.style.height = '46px';
    }
    return node;
  }
}
