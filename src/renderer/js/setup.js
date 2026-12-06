/**
 * "Set Up File Explorer" — the macOS integration panel.
 *
 * Every switch here changes something at the OS level, so each row states
 * plainly what it does — and the first row states what can't be done at all.
 *
 * There is deliberately no "make this the default file manager" toggle. macOS
 * rejects reassigning `public.folder` (paramErr from the LaunchServices API,
 * and hand-edits to the preference file are ignored), so such a switch could
 * only ever appear to work. The rows that remain are the ones that do.
 */

import { el, clear } from './util.js';
import { icon, iconHTML } from './glyphs.js';
import { toast } from './dialog.js';

let overlay = null;

export async function open() {
  if (overlay) return;
  const status = await window.explorer.macos.status();

  overlay = el('div.setup-layer', { role: 'dialog', 'aria-modal': 'true' });
  const card = el('div.setup.glass.glass-dialog.glass--rim.glass--sheen');

  card.append(
    el('div.setup-head', {},
      el('div', {},
        el('h2.setup-title', { text: 'Set Up File Explorer' }),
        el('p.setup-sub', { text: 'Connect File Explorer to macOS so it behaves like a system file manager.' })
      ),
      el('button.icon-button', { type: 'button', 'aria-label': 'Close', html: iconHTML('close'), onclick: close })
    )
  );

  const body = el('div.setup-body.scroll');
  card.append(body);

  /* --- running from source? ------------------------------------------- */
  if (!status.packaged) {
    body.append(el('div.setup-warning', {},
      icon('warning'),
      el('div', {},
        el('div.setup-warning-title', { text: 'Running from source' }),
        el('div', { text: 'System integration needs the built app in /Applications. Run “npm run install:mac”, then open File Explorer from Applications and come back here.' })
      )
    ));
  }

  /* --- what macOS won't allow ------------------------------------------ */
  //
  // This used to be a "Default file manager" toggle. It was removed because it
  // cannot work: macOS returns paramErr for any attempt to reassign
  // `public.folder`, and hand-editing the LaunchServices plist is ignored.
  // Shipping a switch that silently does nothing is worse than saying so.
  body.append(el('div.setup-row', {},
    el('div.setup-row-text', {},
      el('div.setup-row-title', { text: 'Opening folders' }),
      el('div.setup-row-desc', {
        text: status.listedInOpenWith
          ? 'File Explorer is registered as a folder handler, so it appears under “Open With” for any folder.'
          : 'File Explorer is registered as a folder handler.',
      }),
      el('div.setup-row-caveat', {},
        icon('info'),
        el('span', { text: 'macOS won’t let any app replace Finder as the default for folders — LaunchServices rejects the change outright. The options below are the ways to get here in one step instead.' })
      )
    ),
    el('div.setup-row-control', {},
      el('div.setup-ok', {}, icon('success'), el('span', { text: 'Registered' }))
    )
  ));

  /* --- Finder right-click ---------------------------------------------- */
  body.append(section(
    'Add to Finder’s right-click menu',
    'Installs an “Open in File Explorer” Quick Action, so you can jump here from any Finder window.',
    button('Install', async (node) => {
      const result = await window.explorer.macos.installQuickAction();
      if (result.ok) {
        node.textContent = 'Installed';
        node.disabled = true;
        toast({ kind: 'success', message: 'Right-click any folder in Finder → Quick Actions → Open in File Explorer.' });
      } else {
        toast({ kind: 'error', title: 'Couldn’t install', message: result.error });
      }
    })
  ));

  /* --- terminal command ------------------------------------------------- */
  body.append(section(
    'Terminal command',
    'Installs an “explorer” command, so “explorer .” opens the current directory.',
    button('Install', async (node) => {
      const result = await window.explorer.macos.installCLI();
      if (result.ok) {
        node.textContent = 'Installed';
        node.disabled = true;
        toast({
          kind: result.onPath ? 'success' : 'info',
          message: result.onPath
            ? `Installed at ${result.path}.`
            : `Installed at ${result.path}. Add that folder to your PATH to use it.`,
        });
      } else {
        toast({ kind: 'error', title: 'Couldn’t install', message: result.error });
      }
    })
  ));

  /* --- full disk access -------------------------------------------------- */
  body.append(section(
    'Full Disk Access',
    status.fullDiskAccess
      ? 'Granted. File Explorer can browse every folder on this Mac.'
      : 'Not granted. Without it the Recycle Bin will not open at all, and Desktop, Documents and Downloads may refuse to.',
    status.fullDiskAccess
      ? el('div.setup-ok', {}, icon('success'), el('span', { text: 'Granted' }))
      : button('Open Settings', () => window.explorer.macos.openFullDiskAccess())
  ));

  /* --- global shortcut ---------------------------------------------------- */
  const hotkeyRow = section(
    'Global shortcut',
    'A system-wide shortcut that opens File Explorer from any app.',
    hotkeyPicker(status.globalHotkey)
  );
  body.append(hotkeyRow);

  /* --- login item ---------------------------------------------------------- */
  body.append(section(
    'Open at login',
    'Starts File Explorer automatically when you log in.',
    toggle(status.openAtLogin, async (on, setState) => {
      const result = await window.explorer.macos.setOpenAtLogin(on);
      setState(result.enabled);
    })
  ));

  card.append(el('div.setup-foot', {},
    el('div.setup-path', { text: status.bundlePath }),
    el('button.setup-done', { type: 'button', text: 'Done', onclick: close })
  ));

  overlay.append(card);
  document.body.append(overlay);

  overlay.addEventListener('pointerdown', (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener('keydown', onKey, true);
}

export function close() {
  if (!overlay) return;
  document.removeEventListener('keydown', onKey, true);
  overlay.remove();
  overlay = null;
}

function onKey(event) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
  }
}

/* ------------------------------------------------------------- pieces */

function section(title, description, control, caveat) {
  return el('div.setup-row', {},
    el('div.setup-row-text', {},
      el('div.setup-row-title', { text: title }),
      el('div.setup-row-desc', { text: description }),
      caveat ? el('div.setup-row-caveat', {}, icon('info'), el('span', { text: caveat })) : null
    ),
    el('div.setup-row-control', {}, control)
  );
}

/** A Fluent toggle switch. */
function toggle(initial, onChange) {
  const node = el('button.switch', {
    type: 'button',
    role: 'switch',
    'aria-checked': String(!!initial),
    dataset: { on: String(!!initial) },
  }, el('span.switch-thumb'));

  const setState = (on) => {
    node.dataset.on = String(!!on);
    node.setAttribute('aria-checked', String(!!on));
    node.disabled = false;
  };

  node.addEventListener('click', async () => {
    const next = node.dataset.on !== 'true';
    node.disabled = true;
    setState(next);
    node.disabled = true;
    await onChange(next, setState);
    node.disabled = false;
  });
  return node;
}

function button(label, onClick) {
  const node = el('button.setup-button', { type: 'button', text: label });
  node.addEventListener('click', () => onClick(node));
  return node;
}

/** Records the next chord the user presses and registers it. */
function hotkeyPicker(current) {
  const wrap = el('div.hotkey');
  const display = el('button.setup-button.hotkey-field', {
    type: 'button',
    text: current || 'Click to set',
  });
  const clearBtn = el('button.icon-button', {
    type: 'button',
    'aria-label': 'Clear shortcut',
    html: iconHTML('close'),
    hidden: !current,
  });

  let listening = false;

  const stop = () => {
    listening = false;
    display.classList.remove('listening');
    document.removeEventListener('keydown', capture, true);
  };

  const capture = async (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') return stop();

    // Ignore bare modifier presses; wait for the actual key.
    if (['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) return;

    const parts = [];
    if (event.metaKey) parts.push('Command');
    if (event.ctrlKey) parts.push('Control');
    if (event.altKey) parts.push('Alt');
    if (event.shiftKey) parts.push('Shift');
    if (!parts.length) {
      toast({ kind: 'info', message: 'A global shortcut needs at least one modifier.' });
      return;
    }
    parts.push(event.key.length === 1 ? event.key.toUpperCase() : event.key);
    const accelerator = parts.join('+');

    stop();
    const result = await window.explorer.macos.setHotkey(accelerator);
    if (result.registered) {
      display.textContent = accelerator;
      clearBtn.hidden = false;
      toast({ kind: 'success', message: `${accelerator} now opens File Explorer.` });
    } else {
      display.textContent = current || 'Click to set';
      toast({ kind: 'error', title: 'Shortcut unavailable', message: result.error || 'Another app is using it.' });
    }
  };

  display.addEventListener('click', () => {
    if (listening) return stop();
    listening = true;
    display.textContent = 'Press a shortcut…';
    display.classList.add('listening');
    document.addEventListener('keydown', capture, true);
  });

  clearBtn.addEventListener('click', async () => {
    await window.explorer.macos.setHotkey('');
    display.textContent = 'Click to set';
    clearBtn.hidden = true;
  });

  wrap.append(display, clearBtn);
  return wrap;
}
