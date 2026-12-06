/**
 * Quick Look — spacebar preview.
 *
 * Not a Windows feature, but the single Finder habit that would be missed most
 * if this is to replace it. Same gesture: select, press Space, press Space or
 * Escape to dismiss, arrow keys to walk the selection without closing.
 */

import { el, clear, formatSize } from './util.js';
import { iconHTML } from './glyphs.js';
import { kindOf } from './fileicons.js';

import { renderPreviewInto } from './panes.js';

let overlay = null;
let current = null;
let onNavigate = null;

/** Is the panel showing? Used by the key handler to route Space correctly. */
export const isOpen = () => !!overlay;

/**
 * @param {object} entry               file to preview
 * @param {(delta:number) => object|null} navigate  supply the next/previous entry
 */
export function open(entry, navigate) {
  onNavigate = navigate;
  if (overlay) return show(entry);

  overlay = el('div.quicklook', { role: 'dialog', 'aria-modal': 'true' });

  const card = el('div.quicklook-card.glass.glass-dialog.glass--rim.glass--sheen');
  const head = el('div.quicklook-head');
  head.append(
    el('div.quicklook-title', {}, el('span.name', { text: '' }), el('span.meta', { text: '' })),
    el('button.icon-button', { type: 'button', 'aria-label': 'Open', html: iconHTML('openWith'),
      onclick: () => current && window.explorer.open(current.path) }),
    el('button.icon-button', { type: 'button', 'aria-label': 'Close', html: iconHTML('close'), onclick: close })
  );
  const body = el('div.quicklook-body');
  card.append(head, body);
  overlay.append(card);
  document.body.append(overlay);

  // Clicking the dimmed backdrop dismisses, clicking the card does not.
  overlay.addEventListener('pointerdown', (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener('keydown', onKeyDown, true);

  show(entry);
}

export function close() {
  if (!overlay) return;
  document.removeEventListener('keydown', onKeyDown, true);
  overlay.remove();
  overlay = null;
  current = null;
  onNavigate = null;
}

/** Toggle, which is what the Space key actually does. */
export function toggle(entry, navigate) {
  if (overlay) close();
  else if (entry) open(entry, navigate);
}

function show(entry) {
  current = entry;
  const title = overlay.querySelector('.quicklook-title');
  title.querySelector('.name').textContent = entry.name;
  title.querySelector('.meta').textContent = entry.isDir
    ? kindOf(entry)
    : `${kindOf(entry)} — ${formatSize(entry.size)}`;

  const body = overlay.querySelector('.quicklook-body');
  clear(body);
  const frame = el('div.preview-frame');
  body.append(frame);
  renderPreviewInto(frame, entry, () => current === entry);
}

function onKeyDown(event) {
  if (!overlay) return;
  switch (event.key) {
    case 'Escape':
    case ' ':
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    case 'ArrowDown':
    case 'ArrowRight': {
      event.preventDefault();
      event.stopPropagation();
      const next = onNavigate?.(1);
      if (next) show(next);
      return;
    }
    case 'ArrowUp':
    case 'ArrowLeft': {
      event.preventDefault();
      event.stopPropagation();
      const prev = onNavigate?.(-1);
      if (prev) show(prev);
      return;
    }
    case 'Enter':
      event.preventDefault();
      event.stopPropagation();
      if (current) window.explorer.open(current.path);
      return;
    default:
      // Swallow everything else so the file list doesn't act on it behind us.
      event.stopPropagation();
  }
}
