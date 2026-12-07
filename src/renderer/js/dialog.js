/**
 * In-app dialogs, toasts and the transfer-progress card.
 *
 * These are drawn in the renderer rather than using Electron's native dialogs
 * so they inherit the Liquid Glass treatment and match on both platforms.
 * The native `messageBox` stays available for genuinely modal OS-level prompts.
 */

import { el, clear } from './util.js';
import { icon, iconHTML } from './glyphs.js';

/* ------------------------------------------------------------------ modal */

let dialogLayer = null;

function layer() {
  if (!dialogLayer) {
    dialogLayer = el('div.dialog-layer', { hidden: true });
    document.body.append(dialogLayer);
  }
  return dialogLayer;
}

/**
 * A WinUI-style content dialog.
 * `onOpen` receives `{ setDetail, setMessage }` so a dialog can keep updating
 * while it is up (Properties counting a folder's size); `onClose` runs once it
 * is dismissed, however that happens.
 * @param {{title:string, message?:string, detail?:string, wide?:boolean, input?:{label?:string,value?:string,selectRange?:[number,number]}, buttons:{label:string,value:any,primary?:boolean,danger?:boolean}[], onOpen?:Function, onClose?:Function}} opts
 * @returns {Promise<{value:any, input?:string}>}
 */
export function showDialog(opts) {
  return new Promise((resolve) => {
    const host = layer();
    host.hidden = false;
    clear(host);

    const card = el('div.dialog.glass.glass-dialog.glass--rim.glass--sheen', {
      role: 'dialog',
      'aria-modal': 'true',
      dataset: opts.wide ? { wide: 'true' } : {},
    });
    const body = el('div.dialog-body');
    body.append(el('h2.dialog-title', { text: opts.title }));
    const messageNode = el('p.dialog-text', { text: opts.message || '', hidden: !opts.message });
    const detailNode = el('p.dialog-detail', { text: opts.detail || '', hidden: !opts.detail });
    body.append(messageNode, detailNode);

    let input = null;
    if (opts.input) {
      const field = el('div.dialog-field');
      input = el('input', { type: 'text', value: opts.input.value ?? '', spellcheck: 'false' });
      field.append(input);
      body.append(field);
    }

    const foot = el('div.dialog-foot');
    const finish = (value) => {
      host.hidden = true;
      clear(host);
      document.removeEventListener('keydown', onKey, true);
      try {
        opts.onClose?.();
      } catch {
        /* a cleanup hook must not strand the dialog */
      }
      resolve({ value, input: input?.value });
    };

    for (const button of opts.buttons) {
      foot.append(el('button', {
        type: 'button',
        text: button.label,
        dataset: {
          ...(button.primary ? { primary: 'true' } : {}),
          ...(button.danger ? { danger: 'true' } : {}),
        },
        onclick: () => finish(button.value),
      }));
    }

    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish(opts.buttons.find((b) => b.cancel)?.value ?? null);
      } else if (event.key === 'Enter' && (!input || document.activeElement === input)) {
        event.preventDefault();
        event.stopPropagation();
        const primary = opts.buttons.find((b) => b.primary) || opts.buttons[0];
        finish(primary.value);
      }
    };
    document.addEventListener('keydown', onKey, true);

    card.append(body, foot);
    host.append(card);

    opts.onOpen?.({
      setDetail: (text) => {
        if (!host.contains(detailNode)) return;
        detailNode.textContent = text;
        detailNode.hidden = !text;
      },
      setMessage: (text) => {
        if (!host.contains(messageNode)) return;
        messageNode.textContent = text;
        messageNode.hidden = !text;
      },
    });

    // Focus the input (with Explorer's select-the-stem behaviour) or the primary button.
    requestAnimationFrame(() => {
      if (input) {
        input.focus();
        const range = opts.input.selectRange;
        range ? input.setSelectionRange(range[0], range[1]) : input.select();
      } else {
        host.querySelector('[data-primary="true"], button')?.focus();
      }
    });
  });
}

/** Yes/No confirmation, with an optional destructive styling. */
export function confirmDialog({ title, message, detail, confirmLabel = 'Yes', cancelLabel = 'No', danger = false }) {
  return showDialog({
    title,
    message,
    detail,
    buttons: [
      { label: confirmLabel, value: true, primary: !danger, danger },
      { label: cancelLabel, value: false, cancel: true },
    ],
  }).then((r) => r.value === true);
}

/** Single-line prompt, used by Rename and New folder. */
export async function promptDialog({ title, message, value = '', selectStem = true }) {
  const dot = value.lastIndexOf('.');
  const range = selectStem && dot > 0 ? [0, dot] : [0, value.length];
  const result = await showDialog({
    title,
    message,
    input: { value, selectRange: range },
    buttons: [
      { label: 'OK', value: 'ok', primary: true },
      { label: 'Cancel', value: null, cancel: true },
    ],
  });
  return result.value === 'ok' ? result.input : null;
}

/* ----------------------------------------------------------------- toasts */

let toastLayer = null;

/**
 * Non-blocking notification.
 * @param {{kind?:'info'|'error'|'success', title?:string, message:string, timeout?:number}} opts
 */
export function toast({ kind = 'info', title, message, timeout = 5000 }) {
  if (!toastLayer) {
    toastLayer = el('div.toast-layer');
    document.body.append(toastLayer);
  }

  const node = el('div.toast.glass.glass-flyout.glass--rim.glass--sheen', { dataset: { kind } });
  node.append(icon(kind === 'error' ? 'error' : kind === 'success' ? 'success' : 'info'));

  const text = el('div.toast-text');
  if (title) text.append(el('div.toast-title', { text: title }));
  text.append(el('div', { text: message }));
  node.append(text);

  const dismiss = () => {
    node.dataset.leaving = 'true';
    node.addEventListener('animationend', () => node.remove(), { once: true });
  };
  node.append(el('button.toast-close', { type: 'button', 'aria-label': 'Dismiss', html: iconHTML('close'), onclick: dismiss }));

  toastLayer.append(node);
  if (timeout) setTimeout(dismiss, timeout);
  return dismiss;
}

/* --------------------------------------------------------- transfer card */

/**
 * Progress UI for a copy or move.
 * Returns handles the caller drives as bytes land.
 */
export function transferDialog({ title, onCancel }) {
  const host = layer();
  host.hidden = false;
  clear(host);

  const card = el('div.transfer.glass.glass-dialog.glass--rim.glass--sheen', { role: 'dialog', 'aria-modal': 'true' });

  const head = el('div.transfer-head');
  head.append(icon('copy'), el('div.transfer-title', { text: title }));
  card.append(head);

  const fill = el('span', { style: { width: '0%' } });
  const bar = el('div.transfer-bar', { dataset: { indeterminate: 'true' } }, fill);
  card.append(bar);

  const nameNode = el('div.name', { text: 'Preparing…' });
  const countNode = el('div.count', { text: '' });
  card.append(el('div.transfer-meta', {}, nameNode, countNode));

  const actions = el('div.transfer-actions');
  actions.append(el('button', {
    type: 'button',
    text: 'Cancel',
    onclick: () => {
      onCancel?.();
      nameNode.textContent = 'Cancelling…';
    },
  }));
  card.append(actions);
  host.append(card);

  return {
    /** @param {{done:number,total:number,count:number,index:number,name:string}} p */
    update(p) {
      if (p.total > 0) {
        bar.dataset.indeterminate = 'false';
        fill.style.width = `${Math.min(100, (p.done / p.total) * 100).toFixed(1)}%`;
      }
      if (p.name) nameNode.textContent = p.name;
      countNode.textContent = p.count ? `${Math.min(p.index + 1, p.count)} of ${p.count}` : '';
    },
    close() {
      host.hidden = true;
      clear(host);
    },
  };
}
