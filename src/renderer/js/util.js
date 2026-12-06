/**
 * Formatting and small DOM helpers.
 *
 * The formatting functions reproduce Explorer's exact output — "1.44 MB" not
 * "1.4 MB", "8/28/2026 11:10 AM" not "Aug 28, 2026". Those strings are half of
 * what makes a details view look right.
 */

/* ------------------------------------------------------------ formatting */

const UNITS = ['bytes', 'KB', 'MB', 'GB', 'TB', 'PB'];

/**
 * Explorer's size format: binary units, 0 decimals for bytes/KB, and the value
 * always rounded *up* to the next KB (a 1-byte file shows "1 KB").
 */
export function formatSize(bytes) {
  if (bytes === 0) return '0 bytes';
  if (bytes < 1024) return `${bytes} bytes`;

  let value = bytes / 1024;
  let unit = 1;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  // KB is shown as a whole number, larger units get up to 2 significant decimals.
  if (unit === 1) return `${Math.ceil(value).toLocaleString()} KB`;
  const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${UNITS[unit]}`;
}

/** Exact byte count with thousands separators, for the properties sheet. */
export function formatBytes(bytes) {
  return `${bytes.toLocaleString()} bytes`;
}

/** Explorer's date column: M/D/YYYY h:mm AM/PM in the user's locale. */
export function formatDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const date = d.toLocaleDateString(undefined, { year: 'numeric', month: 'numeric', day: 'numeric' });
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${date} ${time}`;
}

/** Relative phrasing used by the Home page's activity line. */
export function formatRelative(ms) {
  if (!ms) return '';
  const diff = Date.now() - ms;
  const min = Math.round(diff / 60000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  if (day === 1) return 'Yesterday';
  if (day < 7) return `${day} days ago`;
  return formatDate(ms).split(' ')[0];
}

/** "132 items" / "1 item" / "3 items selected". */
export function pluralItems(n, suffix = '') {
  return `${n.toLocaleString()} item${n === 1 ? '' : 's'}${suffix ? ' ' + suffix : ''}`;
}

/* ------------------------------------------------------------------ paths */

export const SEP = '/';

export function basename(p) {
  if (!p || p === SEP) return p;
  const clean = p.endsWith(SEP) ? p.slice(0, -1) : p;
  return clean.slice(clean.lastIndexOf(SEP) + 1) || SEP;
}

export function dirname(p) {
  if (!p || p === SEP) return SEP;
  const clean = p.endsWith(SEP) ? p.slice(0, -1) : p;
  const i = clean.lastIndexOf(SEP);
  if (i <= 0) return SEP;
  return clean.slice(0, i);
}

export function joinPath(...parts) {
  return parts
    .filter(Boolean)
    .join(SEP)
    .replace(/\/{2,}/g, SEP);
}

/** Split into breadcrumb segments: [{ name, path }]. */
export function pathSegments(p) {
  if (!p || p === SEP) return [{ name: SEP, path: SEP }];
  const out = [];
  const parts = p.split(SEP).filter(Boolean);
  let acc = '';
  for (const part of parts) {
    acc += SEP + part;
    out.push({ name: part, path: acc });
  }
  return out;
}

/** Name without its extension, for select-on-rename. */
export function stem(name) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

/* -------------------------------------------------------------------- DOM */

/**
 * Terse element builder.
 * @param {string} tag  optionally with classes: `div.foo.bar`
 * @param {object} [props]  attributes; `class`, `text`, `html`, `dataset`, `on*`
 * @param {...(Node|string)} children
 */
export function el(tag, props = {}, ...children) {
  const [name, ...classes] = tag.split('.');
  const node = document.createElement(name || 'div');
  if (classes.length) node.className = classes.join(' ');

  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = [node.className, value].filter(Boolean).join(' ');
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, value);
  }

  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

/* ------------------------------------------------------------- scheduling */

export function debounce(fn, ms = 150) {
  let timer;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(timer);
  return wrapped;
}

export function throttle(fn, ms = 60) {
  let last = 0;
  let pending = null;
  return (...args) => {
    const now = Date.now();
    if (now - last >= ms) {
      last = now;
      fn(...args);
    } else {
      clearTimeout(pending);
      pending = setTimeout(() => {
        last = Date.now();
        fn(...args);
      }, ms - (now - last));
    }
  };
}

/** requestAnimationFrame as a promise, for sequencing layout reads. */
export const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

/* -------------------------------------------------------------- comparison */

/**
 * Natural sort, matching Explorer's: "file2" before "file10", case-insensitive,
 * and folders are ordered before files by the caller.
 */
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export const compareNames = (a, b) => collator.compare(a, b);

/** Clamp helper used by splitters and marquee maths. */
export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

/** Escape a string for safe use inside a RegExp. */
export const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Escape for safe innerHTML interpolation. */
export function escapeHTML(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
