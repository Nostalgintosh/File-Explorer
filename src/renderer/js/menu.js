/**
 * Context menus and dropdown flyouts.
 *
 * Behaviours reproduced from Windows 11 that a naive menu misses:
 *   - submenus open on hover after a short delay, and close on a delay too, so
 *     the pointer can cut diagonally across a sibling row without losing them
 *   - a menu that would overflow the viewport flips instead of being clipped
 *   - Escape closes one level; a click outside closes the whole stack
 *   - full keyboard navigation, including type-ahead on the first letter
 */

import { el } from './util.js';
import { icon, iconHTML } from './glyphs.js';

const SUBMENU_OPEN_DELAY = 220;
const SUBMENU_CLOSE_DELAY = 280;

let layer = null;
/** Open menus, outermost first. */
let stack = [];
let closeHandler = null;

function ensureLayer() {
  if (layer) return layer;
  layer = el('div.menu-layer', { id: 'menu-layer' });
  document.body.append(layer);
  return layer;
}

/**
 * @typedef {object} MenuItem
 * @property {'item'|'separator'|'header'|'iconbar'} [type]
 * @property {string} [label]
 * @property {string} [icon]        glyph name
 * @property {string} [image]       icon-pack URL, used instead of a glyph
 * @property {string} [accel]       accelerator text
 * @property {boolean} [disabled]
 * @property {boolean} [danger]     red hover, for Delete
 * @property {boolean|'radio'} [checked]
 * @property {MenuItem[]} [items]   submenu
 * @property {() => void} [action]
 * @property {MenuItem[]} [buttons] for type 'iconbar'
 */

/**
 * Open a menu at a point (or anchored to an element).
 * @param {MenuItem[]} items
 * @param {{ x?: number, y?: number, anchor?: HTMLElement, align?: 'start'|'end', onClose?: () => void }} opts
 */
export function openMenu(items, opts = {}) {
  closeAll();
  const root = buildMenu(items, 0);
  ensureLayer().dataset.open = 'true';
  layer.append(root);
  position(root, opts);
  stack = [{ node: root, items }];
  closeHandler = opts.onClose || null;

  requestAnimationFrame(() => {
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', closeAll);
    window.addEventListener('resize', closeAll);
  });
  return root;
}

export function closeAll() {
  if (!stack.length) return;
  for (const level of stack) level.node.remove();
  stack = [];
  if (layer) layer.dataset.open = 'false';
  document.removeEventListener('pointerdown', onDocumentPointerDown, true);
  document.removeEventListener('keydown', onKeyDown, true);
  window.removeEventListener('blur', closeAll);
  window.removeEventListener('resize', closeAll);
  // Let anchors drop their aria-expanded state.
  for (const node of document.querySelectorAll('[aria-expanded="true"]')) {
    node.setAttribute('aria-expanded', 'false');
  }
  closeHandler?.();
  closeHandler = null;
}

export const isMenuOpen = () => stack.length > 0;

/** Close every level deeper than `depth`. */
function closeFrom(depth) {
  while (stack.length > depth + 1) stack.pop().node.remove();
}

/* ---------------------------------------------------------------- build */

function buildMenu(items, depth) {
  const menu = el('div.menu.glass.glass-flyout.glass--rim.glass--refract.glass--sheen', {
    role: 'menu',
    dataset: { depth: String(depth) },
  });

  for (const item of items) {
    if (!item) continue;
    if (item.type === 'separator') {
      menu.append(el('div.menu-separator', { role: 'separator' }));
    } else if (item.type === 'header') {
      menu.append(el('div.menu-header', { text: item.label }));
    } else if (item.type === 'iconbar') {
      menu.append(buildIconBar(item));
    } else {
      menu.append(buildItem(item, depth));
    }
  }
  return menu;
}

/** The horizontal cut/copy/paste/rename/share/delete strip. */
function buildIconBar(item) {
  const bar = el('div.menu-iconbar');
  for (const button of item.buttons) {
    const node = el('button', {
      type: 'button',
      title: button.label,
      'aria-label': button.label,
      disabled: !!button.disabled,
      dataset: button.danger ? { danger: 'true' } : {},
      onclick: () => {
        closeAll();
        button.action?.();
      },
    });
    const glyph = icon(button.icon);
    if (glyph) node.append(glyph);
    bar.append(node);
  }
  return bar;
}

function buildItem(item, depth) {
  const hasSub = Array.isArray(item.items) && item.items.length > 0;

  const node = el('div.menu-item', {
    role: 'menuitem',
    tabindex: '-1',
    dataset: {
      ...(item.disabled ? { disabled: 'true' } : {}),
      ...(item.danger ? { danger: 'true' } : {}),
      ...(hasSub ? { submenu: 'true' } : {}),
    },
  });

  // Leading slot: a check/radio mark, an icon-pack image, or a glyph.
  if (item.checked) {
    const mark = el('div.menu-check', { dataset: { kind: item.checked === 'radio' ? 'radio' : 'check' } });
    mark.append(icon(item.checked === 'radio' ? 'radioDot' : 'check'));
    node.append(mark);
  } else if (item.image) {
    node.append(el('div.menu-icon', {}, el('img', { src: item.image, alt: '' })));
  } else if (item.icon) {
    const slot = el('div.menu-icon');
    const glyph = icon(item.icon);
    if (glyph) slot.append(glyph);
    node.append(slot);
  } else {
    node.append(el('div.menu-icon'));
  }

  node.append(el('span.menu-label', { text: item.label ?? '' }));

  if (item.accel) node.append(el('span.menu-accel', { text: item.accel }));

  if (hasSub) {
    const arrow = el('span.menu-submenu-arrow', { html: iconHTML('chevronRight') });
    node.append(arrow);
  }

  if (item.disabled) return node;

  /* --- interaction ---------------------------------------------------- */

  let openTimer = null;
  let closeTimer = null;

  const openSub = () => {
    clearTimeout(closeTimer);
    if (stack.length > depth + 1 && stack[depth + 1].parentItem === item) return;
    closeFrom(depth);
    const sub = buildMenu(item.items, depth + 1);
    layer.append(sub);
    positionSubmenu(sub, node);
    stack.push({ node: sub, items: item.items, parentItem: item, parentNode: node });
    node.dataset.active = 'true';
  };

  if (hasSub) {
    node.addEventListener('pointerenter', () => {
      clearTimeout(closeTimer);
      openTimer = setTimeout(openSub, SUBMENU_OPEN_DELAY);
    });
    node.addEventListener('pointerleave', (e) => {
      clearTimeout(openTimer);
      // Keep the submenu alive while the pointer travels toward it.
      closeTimer = setTimeout(() => {
        const sub = stack[depth + 1];
        if (sub && !sub.node.matches(':hover')) {
          closeFrom(depth);
          delete node.dataset.active;
        }
      }, SUBMENU_CLOSE_DELAY);
    });
    node.addEventListener('click', (e) => {
      e.stopPropagation();
      clearTimeout(openTimer);
      openSub();
    });
  } else {
    node.addEventListener('pointerenter', () => {
      // Entering a leaf closes any sibling's submenu.
      closeFrom(depth);
    });
    node.addEventListener('click', (e) => {
      e.stopPropagation();
      closeAll();
      item.action?.();
    });
  }

  return node;
}

/* ------------------------------------------------------------ positioning */

const MARGIN = 8;

function position(menu, { x = 0, y = 0, anchor, align = 'start' }) {
  // Measure off-screen first; the menu is already in the DOM but unpositioned.
  const rect = menu.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let left = x;
  let top = y;

  if (anchor) {
    const a = anchor.getBoundingClientRect();
    left = align === 'end' ? a.right - rect.width : a.left;
    top = a.bottom + 4;
    // Not enough room below: open above the anchor instead.
    if (top + rect.height > vh - MARGIN && a.top - rect.height - 4 > MARGIN) {
      top = a.top - rect.height - 4;
      menu.dataset.flip = 'up';
    }
    anchor.setAttribute('aria-expanded', 'true');
  } else {
    // Pointer-invoked: prefer down-right, flip when it won't fit.
    if (left + rect.width > vw - MARGIN) left = Math.max(MARGIN, x - rect.width);
    if (top + rect.height > vh - MARGIN) {
      top = Math.max(MARGIN, y - rect.height);
      menu.dataset.flip = 'up';
    }
  }

  menu.style.left = `${Math.max(MARGIN, Math.min(left, vw - rect.width - MARGIN))}px`;
  menu.style.top = `${Math.max(MARGIN, Math.min(top, vh - rect.height - MARGIN))}px`;
}

/** Submenus fly out to the right, flipping left at the viewport edge. */
function positionSubmenu(sub, parentRow) {
  const rect = sub.getBoundingClientRect();
  const p = parentRow.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let left = p.right - 2;
  if (left + rect.width > vw - MARGIN) left = p.left - rect.width + 2;

  // Align the submenu's first row with the row that opened it.
  let top = p.top - 5;
  if (top + rect.height > vh - MARGIN) top = Math.max(MARGIN, vh - rect.height - MARGIN);

  sub.style.left = `${Math.max(MARGIN, left)}px`;
  sub.style.top = `${top}px`;
}

/* -------------------------------------------------------------- keyboard */

function onDocumentPointerDown(event) {
  if (stack.some((level) => level.node.contains(event.target))) return;
  closeAll();
}

function rowsOf(menu) {
  return [...menu.querySelectorAll('.menu-item:not([data-disabled="true"])')];
}

function onKeyDown(event) {
  if (!stack.length) return;
  const top = stack[stack.length - 1];
  const rows = rowsOf(top.node);
  const current = rows.indexOf(document.activeElement);

  const focus = (index) => {
    const row = rows[(index + rows.length) % rows.length];
    row?.focus();
  };

  switch (event.key) {
    case 'Escape':
      event.preventDefault();
      event.stopPropagation();
      if (stack.length > 1) {
        const level = stack.pop();
        level.node.remove();
        delete level.parentNode?.dataset.active;
        level.parentNode?.focus();
      } else {
        closeAll();
      }
      return;

    case 'ArrowDown':
      event.preventDefault();
      focus(current + 1);
      return;

    case 'ArrowUp':
      event.preventDefault();
      focus(current < 0 ? rows.length - 1 : current - 1);
      return;

    case 'ArrowRight':
      if (document.activeElement?.dataset.submenu === 'true') {
        event.preventDefault();
        document.activeElement.click();
        requestAnimationFrame(() => rowsOf(stack[stack.length - 1].node)[0]?.focus());
      }
      return;

    case 'ArrowLeft':
      if (stack.length > 1) {
        event.preventDefault();
        const level = stack.pop();
        level.node.remove();
        delete level.parentNode?.dataset.active;
        level.parentNode?.focus();
      }
      return;

    case 'Home':
      event.preventDefault();
      focus(0);
      return;

    case 'End':
      event.preventDefault();
      focus(rows.length - 1);
      return;

    case 'Enter':
    case ' ':
      if (document.activeElement?.classList.contains('menu-item')) {
        event.preventDefault();
        document.activeElement.click();
      }
      return;

    default: {
      // Type-ahead: jump to the next row starting with the typed letter.
      if (event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey) return;
      const letter = event.key.toLowerCase();
      const start = current + 1;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[(start + i) % rows.length];
        const label = row.querySelector('.menu-label')?.textContent?.toLowerCase() || '';
        if (label.startsWith(letter)) {
          event.preventDefault();
          row.focus();
          return;
        }
      }
    }
  }
}
