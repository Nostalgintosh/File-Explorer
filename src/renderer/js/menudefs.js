/**
 * Menu structures.
 *
 * Every menu here is transcribed from Windows 11 — the ordering, the separators,
 * the accelerator text and the "Show more options" escape hatch at the bottom.
 * Each builder takes the `actions` object from app.js so this file stays purely
 * declarative and the behaviour lives in one place.
 */

import { store, HOME_PATH, isVirtual, windowButtonStyle } from './state.js';

const IS_MAC = () => store.env.platform === 'darwin';
/** Accelerator text follows the platform's own convention. */
const mod = (key) => (IS_MAC() ? `⌘${key}` : `Ctrl+${key}`);
const modShift = (key) => (IS_MAC() ? `⇧⌘${key}` : `Ctrl+Shift+${key}`);

/* ------------------------------------------------------ file context menu */

/**
 * Right-click on one or more selected items.
 * @param {object[]} entries
 * @param {object} actions
 */
export function fileMenu(entries, actions) {
  const single = entries.length === 1 ? entries[0] : null;
  const virtual = isVirtual(store.activeTab?.path);
  const allFolders = entries.every((e) => e.isDir);
  const anyFolder = entries.some((e) => e.isDir);
  const favorites = new Set(store.settings.favorites || []);
  const isFavorite = single && favorites.has(single.path);

  return [
    /* The icon strip Windows 11 puts above every file menu. */
    {
      type: 'iconbar',
      buttons: [
        { icon: 'cut', label: 'Cut', action: actions.cut },
        { icon: 'copy', label: 'Copy', action: actions.copy },
        { icon: 'paste', label: 'Paste', action: actions.paste, disabled: !store.clipboard.paths.length },
        { icon: 'rename', label: 'Rename', action: actions.rename, disabled: virtual },
        { icon: 'share', label: 'Share', action: actions.share },
        { icon: 'delete', label: 'Delete', action: actions.delete, danger: true },
      ],
    },

    { label: 'Open', icon: 'openWith', accel: mod('↓'), action: actions.open },
    !allFolders && single && {
      label: 'Open with',
      icon: 'app',
      items: [{ label: 'Loading…', disabled: true }],
      // Populated lazily by app.js when the submenu is first opened.
      lazy: () => actions.openWithSubmenu(single),
    },
    anyFolder && { label: 'Open in new tab', icon: 'newTab', action: actions.openInNewTab },
    anyFolder && { label: 'Open in new window', icon: 'newWindow', action: actions.openInNewWindow },

    { type: 'separator' },

    {
      label: isFavorite ? 'Remove from Favorites' : 'Add to Favorites',
      icon: isFavorite ? 'starFilled' : 'star',
      disabled: entries.length !== 1,
      action: actions.toggleFavorite,
    },
    allFolders && { label: 'Pin to Quick access', icon: 'pin', action: actions.pin },

    { type: 'separator' },

    single && !single.isDir && /\.zip$/i.test(single.name) && actions.canExtract() && {
      label: 'Extract All…', icon: 'compress', action: actions.extract,
    },
    { label: 'Compress to ZIP file', icon: 'compress', action: actions.compress },
    { label: 'Copy as path', icon: 'copy', accel: modShift('C'), action: actions.copyPath },
    { label: 'Create shortcut', icon: 'shortcut', action: actions.createShortcut },

    { type: 'separator' },

    { label: entries.length > 1 ? `Rename ${entries.length} items…` : 'Rename', icon: 'rename', accel: 'F2', disabled: virtual, action: actions.rename },
    { label: 'Delete', icon: 'delete', accel: IS_MAC() ? '⌘⌫' : 'Del', danger: true, action: actions.delete },

    { type: 'separator' },

    { label: IS_MAC() ? 'Reveal in Finder' : 'Show in file manager', icon: 'folder', action: actions.reveal },
    { label: 'Properties', icon: 'properties', accel: IS_MAC() ? '⌘I' : 'Alt+Enter', action: actions.properties },
  ].filter(Boolean);
}

/* ------------------------------------------------ background context menu */

/**
 * Right-click on empty space — the menu in the second reference screenshot.
 */
export function backgroundMenu(actions) {
  const settings = store.settings;
  const virtual = isVirtual(store.activeTab?.path);
  const home = store.activeTab?.path === HOME_PATH;

  return [
    !home && { label: 'View', icon: 'view', items: viewMenu(actions) },
    !home && { label: 'Sort by', icon: 'sort', items: sortMenu(actions) },
    // Grouping stays hidden until the list can interleave headers without
    // giving up virtualised performance in very large folders.
    { label: 'Refresh', icon: 'refresh', accel: mod('R'), action: actions.refresh },

    { type: 'separator' },

    !virtual && { label: 'Paste', icon: 'paste', accel: mod('V'), disabled: !store.clipboard.paths.length, action: actions.paste },
    !virtual && { label: 'Undo', icon: 'undo', accel: mod('Z'), disabled: !actions.canUndo(), action: actions.undo },
    !virtual && { label: 'Open in Terminal', icon: 'terminal', action: actions.openTerminal },

    { type: 'separator' },

    !virtual && { label: 'New', icon: 'newItem', items: newMenu(actions) },

    { type: 'separator' },

    { label: 'Liquid Glass', icon: 'personalize', items: glassMenu(actions) },
    { label: 'Display settings', icon: 'display', items: themeMenu(actions) },
    { label: 'Properties', icon: 'properties', action: actions.folderProperties },
  ].filter(Boolean);
}

/* --------------------------------------------------------------- submenus */

/** The "New ▸" submenu, matching the first reference screenshot. */
export function newMenu(actions) {
  return [
    { label: 'Folder', icon: 'folder', accel: modShift('N'), action: () => actions.newFolder() },
    { label: 'Shortcut', icon: 'shortcut', action: () => actions.newShortcut() },
    { type: 'separator' },
    { label: 'Text Document', icon: 'document', action: () => actions.newFile('New Text Document.txt') },
    { label: 'Markdown Document', icon: 'document', action: () => actions.newFile('New Document.md') },
    { label: 'Bitmap image', icon: 'personalize', action: () => actions.newFile('New Bitmap Image.bmp') },
    { type: 'separator' },
    { label: 'Compressed (zipped) Folder', icon: 'compress', action: () => actions.newZip() },
  ];
}

/** The "View ▸" submenu, matching the third reference screenshot. */
export function viewMenu(actions) {
  const current = store.settings.viewMode;
  const mode = (label, value, glyph, accel) => ({
    label,
    icon: glyph,
    accel,
    checked: current === value ? 'radio' : undefined,
    action: () => actions.setView(value),
  });

  return [
    mode('Extra large icons', 'icons-xlarge', 'viewIconsLarge', modShift('1')),
    mode('Large icons', 'icons-large', 'viewIconsLarge', modShift('2')),
    mode('Medium icons', 'icons-medium', 'viewIconsMedium', modShift('3')),
    mode('Small icons', 'icons-small', 'viewIconsSmall', modShift('4')),
    mode('List', 'list', 'viewList', modShift('5')),
    mode('Details', 'details', 'viewDetails', modShift('6')),
    mode('Tiles', 'tiles', 'viewTiles', modShift('7')),
    mode('Content', 'content', 'viewContent', modShift('8')),
    { type: 'separator' },
    { label: 'Compact view', checked: store.settings.compact ? true : undefined, action: actions.toggleCompact },
    { label: 'Show hidden items', checked: store.settings.showHidden ? true : undefined, accel: modShift('.'), action: actions.toggleHidden },
    { label: 'File name extensions', checked: store.settings.showExtensions ? true : undefined, action: actions.toggleExtensions },
    { type: 'separator' },
    { label: 'Navigation pane', icon: 'navPane', checked: store.settings.navPane !== false ? true : undefined, action: actions.toggleNav },
    { label: 'Details pane', icon: 'detailsPane', checked: store.settings.detailsPane ? true : undefined, accel: modShift('P'), action: actions.toggleDetails },
    { label: 'Preview pane', icon: 'previewPane', checked: store.settings.previewPane ? true : undefined, accel: 'Alt+P', action: actions.togglePreview },
  ];
}

export function sortMenu(actions) {
  const { sortKey, sortDir } = store.settings;
  const key = (label, value) => ({
    label,
    checked: sortKey === value ? 'radio' : undefined,
    action: () => actions.setSort(value),
  });

  return [
    key('Name', 'name'),
    key('Date modified', 'dateModified'),
    key('Type', 'type'),
    key('Size', 'size'),
    key('Date created', 'dateCreated'),
    { type: 'separator' },
    { label: 'Ascending', checked: sortDir === 'asc' ? 'radio' : undefined, action: () => actions.setSortDir('asc') },
    { label: 'Descending', checked: sortDir === 'desc' ? 'radio' : undefined, action: () => actions.setSortDir('desc') },
  ];
}

export function groupMenu(actions) {
  const current = store.settings.groupBy || 'none';
  const key = (label, value) => ({
    label,
    checked: current === value ? 'radio' : undefined,
    action: () => actions.setGroup(value),
  });
  return [
    key('(None)', 'none'),
    key('Name', 'name'),
    key('Date modified', 'dateModified'),
    key('Type', 'type'),
    key('Size', 'size'),
  ];
}

export function filterMenu(actions) {
  const current = store.settings.filter || 'all';
  const key = (label, value, glyph) => ({
    label,
    icon: glyph,
    checked: current === value ? 'radio' : undefined,
    action: () => actions.setFilter(value),
  });
  return [
    key('All items', 'all', 'view'),
    { type: 'separator' },
    key('Folders', 'folder', 'folder'),
    key('Documents', 'document', 'document'),
    key('Images', 'image', 'personalize'),
    key('Audio', 'audio', 'cloud'),
    key('Video', 'video', 'previewPane'),
    key('Archives', 'archive', 'compress'),
    key('Code', 'code', 'terminal'),
  ];
}

/** Liquid Glass on/off plus how far the effect is pushed. */
export function glassMenu(actions) {
  const on = store.settings.glass !== false;
  const level = store.settings.glassLevel || 'balanced';
  const option = (label, value) => ({
    label,
    checked: on && level === value ? 'radio' : undefined,
    disabled: !on,
    action: () => actions.setGlassLevel(value),
  });
  return [
    { label: on ? 'Turn off' : 'Turn on', icon: 'personalize', checked: on ? true : undefined, action: actions.toggleGlass },
    { type: 'separator' },
    { type: 'header', label: 'Intensity' },
    option('Subtle', 'subtle'),
    option('Balanced', 'balanced'),
    option('Vivid', 'vivid'),
  ];
}

export function themeMenu(actions) {
  const theme = store.settings.theme || 'system';
  const buttons = windowButtonStyle();
  const option = (label, value) => ({
    label,
    checked: theme === value ? 'radio' : undefined,
    action: () => actions.setTheme(value),
  });
  return [
    option('Use system setting', 'system'),
    option('Light', 'light'),
    option('Dark', 'dark'),
    { type: 'separator' },
    { label: 'Liquid Glass', items: glassMenu(actions) },
    ...(buttons === 'native' ? [] : [{
      label: 'Window buttons',
      items: [
        { label: 'Windows style', checked: buttons === 'windows' ? 'radio' : undefined, action: () => actions.setWindowButtons('windows') },
        { label: 'macOS traffic lights', checked: buttons === 'mac' ? 'radio' : undefined, action: () => actions.setWindowButtons('mac') },
      ],
    }]),
  ];
}

/* ------------------------------------------------------------ other menus */

/** Right-click on a tab. */
export function tabMenu(tab, actions) {
  return [
    { label: 'New tab', icon: 'newTab', accel: mod('T'), action: actions.newTab },
    { label: 'Duplicate tab', icon: 'copy', action: () => actions.duplicateTab(tab) },
    { type: 'separator' },
    { label: 'Close tab', icon: 'close', accel: mod('W'), action: () => actions.closeTab(tab) },
    { label: 'Close other tabs', disabled: store.tabs.length < 2, action: () => actions.closeOtherTabs(tab) },
    { label: 'Close tabs to the right', disabled: store.tabs.indexOf(tab) === store.tabs.length - 1, action: () => actions.closeTabsToRight(tab) },
    { type: 'separator' },
    { label: 'Open in new window', icon: 'newWindow', action: () => actions.openInNewWindow([{ path: tab.path, isDir: true }]) },
  ];
}

/** Right-click on a navigation-pane row. */
export function sidebarMenu(item, actions) {
  const pinned = (store.settings.pinned || []).some((p) => p.path === item.path);
  return [
    { label: 'Open', icon: 'openWith', action: () => actions.navigate(item.path) },
    { label: 'Open in new tab', icon: 'newTab', action: () => actions.openPathInNewTab(item.path) },
    { label: 'Open in new window', icon: 'newWindow', action: () => actions.openPathInNewWindow(item.path) },
    { type: 'separator' },
    item.kind !== 'quick' && {
      label: pinned ? 'Unpin from Quick access' : 'Pin to Quick access',
      icon: pinned ? 'pinFilled' : 'pin',
      action: () => actions.togglePin(item),
    },
    { label: 'Copy as path', icon: 'copy', action: () => actions.copyTextToClipboard(item.path) },
    { type: 'separator' },
    { label: IS_MAC() ? 'Reveal in Finder' : 'Show in file manager', icon: 'folder', action: () => actions.revealPath(item.path) },
    { label: 'Properties', icon: 'properties', action: () => actions.pathProperties(item.path) },
  ].filter(Boolean);
}

/** The command bar's "See more" overflow. */
export function overflowMenu(actions) {
  return [
    { label: 'Select all', icon: 'selectAll', accel: mod('A'), action: actions.selectAll },
    { label: 'Invert selection', action: actions.invertSelection },
    { label: 'Select none', action: actions.selectNone },
    { type: 'separator' },
    { label: 'Copy as path', icon: 'copy', action: actions.copyPath },
    { label: 'Open in Terminal', icon: 'terminal', action: actions.openTerminal },
    { type: 'separator' },
    { label: 'Preview pane', icon: 'previewPane', checked: store.settings.previewPane ? true : undefined, action: actions.togglePreview },
    { label: 'Details pane', icon: 'detailsPane', checked: store.settings.detailsPane ? true : undefined, action: actions.toggleDetails },
    { type: 'separator' },
    IS_MAC() && !store.env.web && { label: 'Set Up File Explorer…', icon: 'monitor', action: actions.setup },
    { label: 'Options', icon: 'properties', action: actions.options },
    { type: 'separator' },
    { label: 'Keyboard shortcuts', action: actions.shortcuts },
    actions.canCheckUpdates() && { label: 'Check for updates…', icon: 'refresh', action: actions.checkUpdates },
    { label: 'About File Explorer', icon: 'info', action: actions.about },
  ].filter(Boolean);
}
