/**
 * The Home page — Explorer's landing view.
 *
 * A "Recent" carousel of preview cards over a Recent / Favorites / Shared
 * details list. It is a separate renderer from FileView because its rows carry
 * an Activity column and a folder path that a normal listing doesn't have.
 */

import { el, clear, formatDate, basename, dirname } from './util.js';
import { iconFor, packIcon, kindOf, familyOf } from './fileicons.js';
import { icon, iconHTML } from './glyphs.js';
import { store, HOME_PATH } from './state.js';

export class HomeView {
  constructor(root, handlers) {
    this.root = root;
    this.handlers = handlers;
    this.scroller = el('div.content-scroll.scroll', { tabindex: '0' });
    this.host = el('div.home');
    this.scroller.append(this.host);
    this.root.append(this.scroller);
    this.collapsed = false;
    this.entries = [];
    this.refreshToken = 0;

    // Right-clicking Home's empty space offers the same view/sort/theme menu
    // the file list does; without this the page feels inert.
    this.scroller.addEventListener('contextmenu', (event) => {
      if (event.target.closest('.item, .file-card')) return;
      event.preventDefault();
      this.handlers.backgroundContextMenu?.(event);
    });
  }

  show() {
    this.root.append(this.scroller);
  }

  hide() {
    this.scroller.remove();
  }

  async refresh(tab = store.activeTab) {
    if (!tab) return;
    const token = ++this.refreshToken;
    const which = tab?.homeTab || 'recent';

    const result = which === 'shared'
      ? { entries: [] }
      : which === 'favorites'
        ? await window.explorer.favorites()
        : await window.explorer.recents(40);

    if (token !== this.refreshToken || tab !== store.activeTab || tab.path !== HOME_PATH) return;

    this.entries = result.entries || [];
    this.applyFilter(tab);
  }

  applyFilter(tab = store.activeTab) {
    if (!tab || tab.path !== HOME_PATH) return;
    const query = (tab.query || '').trim().toLowerCase();
    tab.entries = query
      ? this.entries.filter((entry) => entry.name.toLowerCase().includes(query))
      : [...this.entries];
    tab.visibleCount = tab.entries.length;
    this.render();
    this.handlers.onLoaded?.(tab.entries.length);
  }

  render() {
    const tab = store.activeTab;
    if (!tab || tab.path !== HOME_PATH) return;
    const visibleEntries = tab.entries;
    clear(this.host);

    /* --- Recent carousel ------------------------------------------------ */
    const which = tab.homeTab || 'recent';
    if (which === 'recent') {
      const section = el('div.home-section', { dataset: this.collapsed ? { collapsed: 'true' } : {} });
      section.append(
        el('button.home-collapse', {
          type: 'button',
          'aria-label': 'Collapse',
          html: iconHTML('chevronDown'),
          onclick: () => { this.collapsed = !this.collapsed; this.render(); },
        }),
        el('span.home-title', { text: 'Recent' })
      );

      const rail = el('div.card-rail');
      const nav = el('div.home-nav');
      nav.append(
        el('button.icon-button', { type: 'button', 'aria-label': 'Scroll left', html: iconHTML('chevronLeft'),
          onclick: () => rail.scrollBy({ left: -440, behavior: 'smooth' }) }),
        el('button.icon-button', { type: 'button', 'aria-label': 'Scroll right', html: iconHTML('chevronRight'),
          onclick: () => rail.scrollBy({ left: 440, behavior: 'smooth' }) })
      );
      section.append(nav);
      this.host.append(section);

      for (const entry of visibleEntries.slice(0, 12)) rail.append(this.card(entry));
      this.host.append(rail);
    }

    /* --- Recent / Favorites / Shared pills ------------------------------ */
    const pills = el('div.pill-tabs');
    for (const [key, label, glyph] of [
      ['recent', 'Recent', 'clock'],
      ['favorites', 'Favorites', 'star'],
      ['shared', 'Shared', 'people'],
    ]) {
      pills.append(el('button.pill', {
        type: 'button',
        dataset: which === key ? { active: 'true' } : {},
        html: iconHTML(glyph),
        onclick: () => {
          if (tab) tab.homeTab = key;
          this.refresh();
        },
      }, el('span', { text: label })));
    }
    this.host.append(pills);

    /* --- details list --------------------------------------------------- */
    const columns = el('div.columns');
    for (const [label, width, align] of [
      ['Name', 320], ['Date accessed', 180], ['Type', 150], ['Activity', 200],
    ]) {
      columns.append(el('div.column', { style: { width: `${width}px` }, dataset: align ? { align } : {} },
        el('span', { text: label })));
    }
    this.host.append(columns);

    const list = el('div.items', { dataset: { view: 'details' } });
    if (!visibleEntries.length) {
      const searching = !!tab.query;
      const title = searching
        ? `No items match "${tab.query}".`
        : which === 'favorites'
          ? 'No favorites yet.'
          : which === 'shared'
            ? 'Shared items aren’t available here.'
            : 'No recent files.';
      const detail = searching
        ? 'Try a different search term.'
        : which === 'favorites'
          ? 'Right-click a file and choose "Add to Favorites" to pin it here.'
          : which === 'shared'
            ? 'Open your cloud provider to manage files shared with you.'
            : 'Files you open in File Explorer will show up here.';
      list.append(el('div.empty-state', { style: { position: 'static', padding: '48px 0' } },
        el('img', { src: packIcon(which === 'favorites' ? 'emblems/star' : 'objects/recent', 256), alt: '' }),
        el('div.title', { text: title }),
        el('div.detail', { text: detail })
      ));
    }

    for (const entry of visibleEntries) list.append(this.row(entry));
    this.host.append(list);
  }

  card(entry) {
    const node = el('div.file-card.glass.glass-card.glass--rim.glass--sheen', {
      role: 'button',
      tabindex: '0',
      dataset: {
        path: entry.path,
        ...(store.activeTab?.selection.has(entry.path) ? { selected: 'true' } : {}),
      },
      onclick: () => this.select(entry),
      ondblclick: () => this.handlers.activate(entry),
      oncontextmenu: (e) => { e.preventDefault(); this.handlers.itemContextMenu(e, [entry]); },
      onkeydown: (e) => this.onEntryKey(e, entry),
    });

    const activity = el('div.file-card-activity');
    activity.append(
      icon('rename'),
      el('div', {},
        el('div.what', { text: entry.activity || 'You edited this' }),
        el('div.when', { text: formatDate(entry.mtime) })
      )
    );
    node.append(activity);

    const preview = el('div.file-card-preview');
    const glyph = el('img.glyph', { src: iconFor(entry, 256), alt: '' });
    preview.append(glyph);
    node.append(preview);

    // Swap in a real thumbnail once it resolves; the icon stays as the fallback.
    if (['image', 'video', 'document'].includes(familyOf(entry))) {
      window.explorer.thumbnail(entry.path, 256).then((result) => {
        if (!result?.thumb || !node.isConnected) return;
        const thumb = el('img.thumb', { src: result.thumb.url, alt: '' });
        thumb.onload = () => glyph.replaceWith(thumb);
      });
    }

    const foot = el('div.file-card-foot');
    foot.append(
      el('img', { src: iconFor(entry, 32), alt: '' }),
      el('div.text', {},
        el('div.name', { text: entry.name, title: entry.name }),
        el('div.where', { text: this.friendlyLocation(entry.path) })
      )
    );
    node.append(foot);
    return node;
  }

  row(entry) {
    const node = el('div.item', {
      role: 'row',
      tabindex: '0',
      dataset: {
        path: entry.path,
        ...(store.activeTab?.selection.has(entry.path) ? { selected: 'true' } : {}),
      },
      ondblclick: () => this.handlers.activate(entry),
      oncontextmenu: (e) => { e.preventDefault(); this.handlers.itemContextMenu(e, [entry]); },
      onclick: () => this.select(entry),
      onkeydown: (e) => this.onEntryKey(e, entry),
    });

    const nameCell = el('div.cell.cell--name', { style: { width: '320px' } });
    nameCell.append(
      el('div.item-icon', { style: { width: '20px', height: '20px', marginRight: '10px' } },
        el('img', { src: iconFor(entry, 32), alt: '' })),
      el('div', { style: { minWidth: 0 } },
        el('div.item-name', { text: entry.name }),
        el('div', { text: this.friendlyLocation(entry.path), style: { fontSize: '11px', color: 'var(--text-secondary)', lineHeight: '13px' } }))
    );
    // The two-line name cell needs a taller row than the standard 30px.
    node.style.height = '44px';

    node.append(
      nameCell,
      el('div.cell', { style: { width: '180px' }, text: formatDate(entry.atime || entry.mtime) }),
      el('div.cell', { style: { width: '150px' }, text: kindOf(entry) }),
      el('div.cell', { style: { width: '200px' }, text: entry.activity || '' })
    );
    return node;
  }

  select(entry) {
    const tab = store.activeTab;
    if (tab) store.setSelection(tab, [entry.path], { anchor: entry.path, focused: entry.path });
  }

  onEntryKey(event, entry) {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.handlers.activate(entry);
    } else if (event.key === ' ') {
      event.preventDefault();
      this.select(entry);
    }
  }

  /** Show "Documents" or "~/Projects/app" rather than a full absolute path. */
  friendlyLocation(path) {
    const dir = dirname(path);
    const home = store.env.home;
    if (home && dir === home) return basename(home);
    if (home && dir.startsWith(home + '/')) return dir.slice(home.length + 1);
    return dir;
  }
}
