/**
 * Web backend.
 *
 * The renderer only ever talks to its host through `window.explorer`. Under
 * Electron that bridge is `preload.mjs`; in a browser it is this module, built
 * on the File System Access API. It is a real backend, not the development
 * mock: every listing, read, rename, copy and delete lands on the user's actual
 * disk, inside the folders they explicitly hand over.
 *
 * Two things follow from the browser's sandbox and shape everything here:
 *
 *   1. There is no filesystem root. A page can only see directory handles the
 *      user has picked, so "This PC" is the list of folders they connected, and
 *      a path like `/Documents/Reports/Q1.pdf` is resolved by walking handles
 *      from the connected root named `Documents`.
 *   2. Handles survive a reload (they are stored in IndexedDB) but permission
 *      to use them may not, and re-granting it needs a user gesture. That is
 *      what the access panel at the bottom of this file is for.
 *
 * Everything the desktop backend can do that a browser genuinely cannot —
 * symlinks, Reveal in Finder, the system trash — reports a clear, specific
 * failure rather than pretending to succeed.
 */

import { createZip } from './webzip.js';

/* ==================================================== persisted root store */

const DB_NAME = 'file-explorer';
const DB_STORE = 'roots';
const SETTINGS_KEY = 'file-explorer:settings';
const CLIPBOARD_KEY = 'file-explorer:clipboard';

/** Recycle Bin folder, created inside a connected root on first use. */
const TRASH_DIR = '.Trash';

function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(DB_STORE)) {
        request.result.createObjectStore(DB_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function tx(db, mode, run) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(DB_STORE, mode);
    const request = run(transaction.objectStore(DB_STORE));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onerror = () => reject(transaction.error);
  });
}

/* ============================================================ path helpers */

const segments = (path) => String(path || '').split('/').filter(Boolean);
const joinPath = (dir, name) => (dir === '/' ? `/${name}` : `${dir.replace(/\/+$/, '')}/${name}`);
const parentOf = (path) => `/${segments(path).slice(0, -1).join('/')}`;
const nameOf = (path) => segments(path).pop() || '/';

function extOf(name, isDir) {
  if (isDir) return '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Run `fn` over `items` with a ceiling on how many are in flight at once. */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return out;
}

/* ========================================================== error mapping */

/**
 * Turn a DOMException into the message and errno the renderer already knows how
 * to present. `EPERM` in particular drives the "you don't have permission"
 * empty state, which is exactly right when a handle's grant has lapsed.
 */
function describe(err, target) {
  const label = nameOf(target) || target;
  switch (err?.name) {
    case 'NotFoundError':
      return { error: `${label} isn’t accessible. It may have been moved or deleted.`, code: 'ENOENT' };
    case 'NotAllowedError':
    case 'SecurityError':
      return { error: `You don’t currently have permission to access ${label}.`, code: 'EPERM' };
    case 'TypeMismatchError':
      return { error: `${label} isn’t a folder.`, code: 'ENOTDIR' };
    case 'NoModificationAllowedError':
      return { error: `${label} is in use by another program.`, code: 'EBUSY' };
    case 'InvalidModificationError':
      return { error: `${label} isn’t empty.`, code: 'ENOTEMPTY' };
    case 'QuotaExceededError':
      return { error: 'There isn’t enough space to complete this operation.', code: 'ENOSPC' };
    default:
      return { error: err?.message || `${label} isn’t accessible.`, code: err?.name || '' };
  }
}

const ok = (extra = {}) => ({ ok: true, ...extra });

/** Take the page in or out of full screen, reporting where it ended up. */
async function toggleWebFullScreen() {
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  else await document.documentElement.requestFullscreen().catch(() => {});
  return !!document.fullscreenElement;
}
const fail = (err, target) => ({ ok: false, ...describe(err, target) });

/* ================================================================== roots */

/** @type {Array<{id: string, name: string, handle: FileSystemDirectoryHandle, locked: boolean}>} */
let roots = [];
let db = null;

/** path -> handle, so walking a deep tree doesn't re-resolve every segment. */
const handles = new Map();

/** Any mutation can invalidate a cached handle, so the cache is generational. */
function invalidate() {
  handles.clear();
}

function uniqueRootName(base) {
  let name = base || 'Folder';
  let n = 2;
  while (roots.some((r) => r.name === name)) name = `${base} (${n++})`;
  return name;
}

async function loadRoots() {
  db = await openDB();
  const stored = (await tx(db, 'readonly', (store) => store.getAll())) || [];
  stored.sort((a, b) => a.addedAt - b.addedAt);
  roots = [];
  for (const record of stored) {
    if (!record.handle) continue;
    const state = await record.handle.queryPermission({ mode: 'readwrite' }).catch(() => 'denied');
    roots.push({
      id: record.id,
      name: record.name,
      handle: record.handle,
      locked: state !== 'granted',
    });
  }
}

/** Ask the user for a folder and connect it. Must run inside a user gesture. */
async function addRoot() {
  let handle;
  try {
    handle = await window.showDirectoryPicker({ mode: 'readwrite', id: 'file-explorer-root' });
  } catch (err) {
    // AbortError is the user closing the picker — not something to report.
    return err?.name === 'AbortError' ? { ok: false, cancelled: true } : fail(err, 'folder');
  }

  for (const existing of roots) {
    if (await existing.handle.isSameEntry(handle).catch(() => false)) {
      if (existing.locked) await unlock(existing);
      return ok({ path: `/${existing.name}`, name: existing.name, existing: true });
    }
  }

  const granted = await handle.requestPermission({ mode: 'readwrite' }).catch(() => 'denied');
  if (granted !== 'granted') {
    return { ok: false, error: 'File Explorer needs read and write access to open that folder.', code: 'EPERM' };
  }

  const name = uniqueRootName(handle.name);
  const record = { id: `root${Date.now().toString(36)}`, name, handle, addedAt: Date.now() };
  await tx(db, 'readwrite', (store) => store.put(record));
  roots.push({ id: record.id, name, handle, locked: false });
  invalidate();
  return ok({ path: `/${name}`, name });
}

/** Re-request a lapsed permission. Must also run inside a user gesture. */
async function unlock(root) {
  const state = await root.handle.requestPermission({ mode: 'readwrite' }).catch(() => 'denied');
  root.locked = state !== 'granted';
  if (!root.locked) invalidate();
  return !root.locked;
}

async function removeRoot(id) {
  roots = roots.filter((r) => r.id !== id);
  await tx(db, 'readwrite', (store) => store.delete(id));
  invalidate();
  return ok();
}

const rootFor = (path) => roots.find((r) => r.name === segments(path)[0]) || null;

/* ==================================================== handle resolution */

/**
 * Walk from a connected root to `path`.
 * @param {string} path
 * @param {'directory'|'file'|'any'} kind
 */
async function resolve(path, kind = 'any') {
  const parts = segments(path);
  if (!parts.length) throw Object.assign(new Error('root'), { name: 'TypeMismatchError' });

  const cached = handles.get(path);
  if (cached && (kind === 'any' || cached.kind === kind)) return cached;

  const root = rootFor(path);
  if (!root) throw Object.assign(new Error(parts[0]), { name: 'NotFoundError' });
  if (root.locked) throw Object.assign(new Error(root.name), { name: 'NotAllowedError' });

  let handle = root.handle;
  let walked = `/${root.name}`;
  for (const part of parts.slice(1)) {
    const next = joinPath(walked, part);
    const known = handles.get(next);
    if (known) {
      handle = known;
    } else {
      // A name is either a directory or a file; try the cheaper guess first and
      // fall back, so one lookup covers both without the caller knowing which.
      const last = next === path;
      const wantFile = last && kind === 'file';
      try {
        handle = wantFile
          ? await handle.getFileHandle(part)
          : await handle.getDirectoryHandle(part);
      } catch (err) {
        if (err?.name !== 'TypeMismatchError' && err?.name !== 'NotFoundError') throw err;
        handle = wantFile
          ? await handle.getDirectoryHandle(part)
          : await handle.getFileHandle(part);
      }
      handles.set(next, handle);
    }
    walked = next;
  }

  if (kind !== 'any' && handle.kind !== kind) {
    throw Object.assign(new Error(nameOf(path)), { name: 'TypeMismatchError' });
  }
  handles.set(path, handle);
  return handle;
}

const resolveDir = (path) => resolve(path, 'directory');
const resolveFile = (path) => resolve(path, 'file');

/* ================================================================ entries */

/**
 * The renderer's Entry shape. The browser exposes only a modification time, so
 * created and accessed mirror it rather than inventing values.
 */
async function toEntry(dir, name, handle) {
  const isDir = handle.kind === 'directory';
  let size = 0;
  let mtime = 0;
  if (!isDir) {
    try {
      const file = await handle.getFile();
      size = file.size;
      mtime = file.lastModified;
    } catch {
      /* a file that vanished mid-listing still gets a row, just without stats */
    }
  }
  return {
    name,
    path: joinPath(dir, name),
    isDir,
    isLink: false,
    hidden: name.startsWith('.'),
    size,
    mtime,
    birthtime: mtime,
    atime: mtime,
    ext: extOf(name, isDir),
  };
}

/** `/` is not a real directory here — it is the list of connected folders. */
function rootListing() {
  return roots.map((root) => ({
    name: root.name,
    path: `/${root.name}`,
    isDir: true,
    isLink: false,
    hidden: false,
    size: 0,
    mtime: 0,
    birthtime: 0,
    atime: 0,
    ext: '',
    locked: root.locked,
  }));
}

async function readDir(dir, opts = {}) {
  const showHidden = opts.showHidden ?? settings.showHidden;
  if (!segments(dir).length) {
    const entries = rootListing();
    return { ok: true, path: '/', entries: showHidden ? entries : entries.filter((e) => !e.hidden) };
  }

  let handle;
  try {
    handle = await resolveDir(dir);
  } catch (err) {
    return { ok: false, path: dir, entries: [], ...describe(err, dir) };
  }

  const children = [];
  try {
    for await (const [name, child] of handle.entries()) children.push([name, child]);
  } catch (err) {
    return { ok: false, path: dir, entries: [], ...describe(err, dir) };
  }

  // Cache what we just learned; expanding the sidebar tree into these folders
  // then costs nothing.
  for (const [name, child] of children) handles.set(joinPath(dir, name), child);

  const entries = await mapLimit(children, 24, ([name, child]) => toEntry(dir, name, child));
  return { ok: true, path: dir, entries: showHidden ? entries : entries.filter((e) => !e.hidden) };
}

async function statPath(target) {
  if (!segments(target).length) {
    return ok({ entry: { name: 'This PC', path: '/', isDir: true, isLink: false, hidden: false, size: 0, mtime: 0, birthtime: 0, atime: 0, ext: '' } });
  }
  try {
    const handle = await resolve(target);
    return ok({ entry: await toEntry(parentOf(target), nameOf(target), handle) });
  } catch (err) {
    return fail(err, target);
  }
}

/* =============================================================== settings */

const DEFAULT_SETTINGS = {
  showHidden: false, showExtensions: true, viewMode: 'details',
  sortKey: 'name', sortDir: 'asc', groupBy: 'none', filter: 'all',
  detailsPane: false, previewPane: false, navPaneWidth: 232, detailsPaneWidth: 300,
  compact: false, theme: 'system', glass: true, accent: '#0a5dc2',
  launchTo: 'home', customLaunchPath: '', pinned: [], favorites: [], recents: [],
  columns: { name: 300, dateModified: 170, type: 130, size: 100 },
  navPane: true,
};

let settings = { ...DEFAULT_SETTINGS };

function loadSettings() {
  try {
    settings = { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    settings = { ...DEFAULT_SETTINGS };
  }
}

const saveSettings = () => {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* private mode, or the quota is full; the session still works in memory */
  }
};

/** Home's Recent list, kept the way the desktop backend keeps it. */
function pushRecent(entry) {
  const list = (settings.recents || []).filter((r) => r.path !== entry.path);
  list.unshift({ ...entry, at: Date.now() });
  settings.recents = list.slice(0, 30);
  saveSettings();
}

/* ============================================================== mutations */

const ILLEGAL = /[\\/:*?"<>|]/;

function validateName(name) {
  if (!name || !name.trim()) return 'Please type a file name.';
  if (name === '.' || name === '..') return 'That name is reserved.';
  if (ILLEGAL.test(name)) return 'A file name can’t contain any of the following characters:  \\ / : * ? " < > |';
  if (name.length > 255) return 'That file name is too long.';
  return null;
}

async function childExists(dirHandle, name) {
  try {
    await dirHandle.getFileHandle(name);
    return true;
  } catch (err) {
    if (err?.name === 'TypeMismatchError') return true;
    if (err?.name !== 'NotFoundError') throw err;
  }
  try {
    await dirHandle.getDirectoryHandle(name);
    return true;
  } catch (err) {
    if (err?.name !== 'NotFoundError') throw err;
    return false;
  }
}

/** Explorer's collision naming: `report.txt` -> `report (2).txt`. */
async function uniqueName(dirHandle, name, isDir = false) {
  const dot = isDir ? -1 : name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let candidate = name;
  let n = 2;
  while (await childExists(dirHandle, candidate)) candidate = `${stem} (${n++})${ext}`;
  return candidate;
}

async function newFolder(parent, name = 'New folder') {
  const bad = validateName(name);
  if (bad) return { ok: false, error: bad };
  try {
    const dir = await resolveDir(parent);
    const unique = await uniqueName(dir, name, true);
    await dir.getDirectoryHandle(unique, { create: true });
    invalidate();
    return ok({ path: joinPath(parent, unique) });
  } catch (err) {
    return fail(err, parent);
  }
}

async function newFile(parent, name = 'New Text Document.txt', contents = '') {
  const bad = validateName(name);
  if (bad) return { ok: false, error: bad };
  try {
    const dir = await resolveDir(parent);
    const unique = await uniqueName(dir, name, false);
    const handle = await dir.getFileHandle(unique, { create: true });
    if (contents) {
      const writable = await handle.createWritable();
      await writable.write(contents);
      await writable.close();
    }
    invalidate();
    return ok({ path: joinPath(parent, unique) });
  } catch (err) {
    return fail(err, parent);
  }
}

async function renameEntry(from, newName) {
  const bad = validateName(newName);
  if (bad) return { ok: false, error: bad };
  const parent = parentOf(from);
  const to = joinPath(parent, newName);
  if (to === from) return ok({ path: from });

  try {
    const dir = await resolveDir(parent);
    if (await childExists(dir, newName)) {
      return { ok: false, error: `There is already a file with the name "${newName}" in this location.` };
    }
    const handle = await resolve(from);

    // Chromium can rename a file handle in place; directories still have to be
    // copied and removed, which is why a folder rename is not instant.
    if (typeof handle.move === 'function' && handle.kind === 'file') {
      await handle.move(newName);
    } else {
      await copyInto(handle, dir, newName, () => {}, { cancelled: false });
      await dir.removeEntry(nameOf(from), { recursive: true });
    }
    invalidate();
    return ok({ path: to });
  } catch (err) {
    return fail(err, from);
  }
}

/* ------------------------------------------------------------- copy tree */

/** Copy one handle into `destDir` under `name`, reporting bytes as they land. */
async function copyInto(handle, destDir, name, onBytes, signal) {
  if (signal.cancelled) return;

  if (handle.kind === 'file') {
    const file = await handle.getFile();
    const target = await destDir.getFileHandle(name, { create: true });
    const writable = await target.createWritable();
    try {
      // Stream in chunks so a large file reports progress instead of freezing
      // the dialog on one write.
      const CHUNK = 4 * 1024 * 1024;
      for (let at = 0; at < file.size; at += CHUNK) {
        if (signal.cancelled) break;
        const slice = file.slice(at, Math.min(at + CHUNK, file.size));
        await writable.write(await slice.arrayBuffer());
        onBytes(slice.size);
      }
      await writable.close();
    } catch (err) {
      await writable.abort().catch(() => {});
      throw err;
    }
    return;
  }

  const target = await destDir.getDirectoryHandle(name, { create: true });
  for await (const [childName, child] of handle.entries()) {
    if (signal.cancelled) return;
    await copyInto(child, target, childName, onBytes, signal);
  }
}

/** Total bytes and item count behind a set of paths. */
async function measure(paths, signal) {
  let bytes = 0;
  let count = 0;

  const walk = async (handle) => {
    if (signal.cancelled) return;
    count++;
    if (handle.kind === 'file') {
      bytes += (await handle.getFile().catch(() => ({ size: 0 }))).size;
      return;
    }
    for await (const [, child] of handle.entries()) {
      if (signal.cancelled) return;
      await walk(child);
    }
  };

  for (const path of paths) {
    try {
      await walk(await resolve(path));
    } catch {
      /* unreadable sources are reported per-item during the transfer itself */
    }
  }
  return { bytes, count };
}

function transferJob(mode, sources, destDir, onProgress) {
  const signal = { cancelled: false };

  const run = async () => {
    const results = [];
    let total = 0;
    let count = sources.length;
    let done = 0;
    let lastTick = 0;

    const tick = (name, index, force = false) => {
      const now = Date.now();
      if (!force && now - lastTick < 80) return;
      lastTick = now;
      onProgress?.({ done, total, count, index, name });
    };

    try {
      ({ bytes: total, count } = await measure(sources, signal));
      const dest = await resolveDir(destDir);

      for (let i = 0; i < sources.length; i++) {
        if (signal.cancelled) break;
        const src = sources[i];
        const name = nameOf(src);
        let placed = null;
        try {
          // Explorer refuses to copy a folder into itself; so do we.
          if (destDir === src || destDir.startsWith(`${src}/`)) {
            results.push({ src, ok: false, error: `You can’t copy "${name}" into itself.` });
            continue;
          }
          const handle = await resolve(src);
          placed = await uniqueName(dest, name, handle.kind === 'directory');

          await copyInto(handle, dest, placed, (n) => {
            done += n;
            tick(name, i);
          }, signal);

          if (signal.cancelled) {
            await dest.removeEntry(placed, { recursive: true }).catch(() => {});
            break;
          }
          if (mode === 'move') {
            const parent = await resolveDir(parentOf(src));
            await parent.removeEntry(name, { recursive: true });
          }
          tick(name, i, true);
          results.push({ src, ok: true, path: joinPath(destDir, placed) });
        } catch (err) {
          if (signal.cancelled) {
            if (placed) await dest.removeEntry(placed, { recursive: true }).catch(() => {});
            break;
          }
          results.push({ src, ok: false, ...describe(err, src) });
        }
      }
    } catch (err) {
      return { ok: false, results, cancelled: signal.cancelled, ...describe(err, destDir) };
    } finally {
      invalidate();
      onProgress?.({ done, total, count, index: sources.length, name: '', finished: true });
    }

    return { ok: results.every((r) => r.ok), results, cancelled: signal.cancelled };
  };

  return { promise: run(), cancel: () => { signal.cancelled = true; } };
}

/* ------------------------------------------------------- delete & trash */

async function deletePermanently(paths) {
  const results = [];
  for (const path of paths) {
    try {
      const parent = await resolveDir(parentOf(path));
      await parent.removeEntry(nameOf(path), { recursive: true });
      results.push({ path, ok: true });
    } catch (err) {
      results.push({ path, ok: false, ...describe(err, path) });
    }
  }
  invalidate();
  return { ok: results.every((r) => r.ok), results };
}

/**
 * The browser has no route to the system Recycle Bin, so Delete moves items
 * into a `.Trash` folder at the top of the connected folder they came from —
 * which is, as it happens, exactly what the XDG trash spec does per-volume.
 */
async function trash(paths) {
  const results = [];
  for (const path of paths) {
    try {
      const root = rootFor(path);
      if (!root) throw Object.assign(new Error(nameOf(path)), { name: 'NotFoundError' });
      if (segments(path).length < 2) {
        results.push({ path, ok: false, error: `${nameOf(path)} is a connected folder. Disconnect it from the navigation pane instead.` });
        continue;
      }

      const bin = await root.handle.getDirectoryHandle(TRASH_DIR, { create: true });
      const handle = await resolve(path);
      const name = await uniqueName(bin, nameOf(path), handle.kind === 'directory');
      await copyInto(handle, bin, name, () => {}, { cancelled: false });
      const parent = await resolveDir(parentOf(path));
      await parent.removeEntry(nameOf(path), { recursive: true });
      results.push({ path, ok: true });
    } catch (err) {
      results.push({ path, ok: false, ...describe(err, path) });
    }
  }
  invalidate();
  return { ok: results.every((r) => r.ok), results };
}

/* -------------------------------------------------------------- compress */

/**
 * Unlike `zip`, this holds the archive's contents in memory, so there has to be
 * a ceiling. Refusing with a sentence beats a tab that dies mid-compress.
 */
const MAX_ZIP_INPUT = 2 * 1024 * 1024 * 1024;

async function compress(paths, destDir) {
  try {
    const dest = await resolveDir(destDir);
    const files = [];
    let total = 0;

    const collect = async (handle, prefix) => {
      if (handle.kind === 'file') {
        const file = await handle.getFile();
        total += file.size;
        if (total > MAX_ZIP_INPUT) {
          throw new Error('these items are too large to compress in a browser tab');
        }
        files.push({ name: prefix, bytes: new Uint8Array(await file.arrayBuffer()), mtime: file.lastModified });
        return;
      }
      let empty = true;
      for await (const [childName, child] of handle.entries()) {
        empty = false;
        await collect(child, `${prefix}/${childName}`);
      }
      // An empty folder still has to appear in the archive.
      if (empty) files.push({ name: `${prefix}/`, bytes: new Uint8Array(0) });
    };

    for (const path of paths) await collect(await resolve(path), nameOf(path));

    const base = paths.length === 1 ? nameOf(paths[0]).replace(/\.[^.]+$/, '') : nameOf(destDir);
    const name = await uniqueName(dest, `${base}.zip`, false);
    const blob = await createZip(files);
    const handle = await dest.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    invalidate();
    return ok({ path: joinPath(destDir, name) });
  } catch (err) {
    return { ok: false, error: `Couldn’t compress these items. ${describe(err, destDir).error}` };
  }
}

/* ================================================= reading file contents */

/**
 * Blob URLs for previews. A page can't reference `file://`, so anything the
 * preview pane, Quick Look or a thumbnail wants has to be materialised first.
 * The cache is small and bounded — old URLs are revoked, or they would pin the
 * file's bytes in memory for as long as the tab is open.
 */
const blobURLs = new Map();
const MAX_BLOBS = 120;

async function blobURL(path) {
  // Keyed on the file's own stamp rather than invalidated on write: a URL still
  // held by a playing <video> must not be revoked underneath it, and an edited
  // file must not come back from the cache.
  const file = await (await resolveFile(path)).getFile();
  const stamp = `${file.size}:${file.lastModified}`;

  const hit = blobURLs.get(path);
  if (hit?.stamp === stamp) return hit.url;

  const url = URL.createObjectURL(file);
  if (blobURLs.size >= MAX_BLOBS) {
    const oldest = blobURLs.keys().next().value;
    URL.revokeObjectURL(blobURLs.get(oldest).url);
    blobURLs.delete(oldest);
  }
  blobURLs.set(path, { url, stamp });
  return url;
}

const WEB_IMAGES = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif']);

async function thumbnail(target) {
  try {
    if (!WEB_IMAGES.has(extOf(nameOf(target), false))) return ok({ thumb: null });
    return ok({ thumb: { kind: 'blob', url: await blobURL(target) } });
  } catch {
    return ok({ thumb: null });
  }
}

async function textPreview(target, max = 256 * 1024) {
  try {
    const file = await (await resolveFile(target)).getFile();
    const slice = file.slice(0, max);
    return ok({
      text: await slice.text(),
      truncated: file.size > max,
      size: file.size,
    });
  } catch (err) {
    return fail(err, target);
  }
}

/**
 * Open a file. The nearest thing a browser has to "hand it to the OS" is a new
 * tab, which Chrome will render for anything it understands and download for
 * anything it doesn't.
 */
async function openPath(target) {
  try {
    const handle = await resolve(target);
    if (handle.kind === 'directory') return ok();
    const url = await blobURL(target);
    pushRecent({ path: target, name: nameOf(target), isDir: false, action: 'opened' });
    // A blocked popup shouldn't mean nothing happens; saving a copy is the other
    // thing "open" can reasonably mean here.
    if (!window.open(url, '_blank', 'noopener')) return download(target);
    return ok();
  } catch (err) {
    return fail(err, target);
  }
}

/** Save a copy through the browser's own download flow. */
async function download(target) {
  try {
    const url = await blobURL(target);
    const link = document.createElement('a');
    link.href = url;
    link.download = nameOf(target);
    link.click();
    return ok();
  } catch (err) {
    return fail(err, target);
  }
}

/* ============================================== folder size and searching */

function folderSizeJob(target, onProgress) {
  const signal = { cancelled: false };

  const run = async () => {
    let bytes = 0;
    let files = 0;
    let folders = 0;
    let lastTick = 0;

    const walk = async (handle) => {
      if (signal.cancelled) return;
      for await (const [, child] of handle.entries()) {
        if (signal.cancelled) return;
        if (child.kind === 'file') {
          files++;
          bytes += (await child.getFile().catch(() => ({ size: 0 }))).size;
        } else {
          folders++;
          await walk(child);
        }
        const now = Date.now();
        if (now - lastTick > 120) {
          lastTick = now;
          onProgress?.({ bytes, files, folders, done: false });
        }
      }
    };

    try {
      await walk(await resolveDir(target));
    } catch (err) {
      return fail(err, target);
    }
    onProgress?.({ bytes, files, folders, done: true });
    return ok({ bytes, files, folders, done: !signal.cancelled, cancelled: signal.cancelled });
  };

  return { promise: run(), cancel: () => { signal.cancelled = true; } };
}

const MAX_HITS = 2000;

function searchJob(root, query, onResults) {
  const signal = { cancelled: false };
  const needle = query.toLowerCase();

  const run = async () => {
    let count = 0;
    let batch = [];
    let lastFlush = Date.now();

    const flush = (force = false) => {
      if (!batch.length) return;
      if (!force && Date.now() - lastFlush < 120) return;
      onResults?.(batch);
      batch = [];
      lastFlush = Date.now();
    };

    const walk = async (dir, handle) => {
      if (signal.cancelled || count >= MAX_HITS) return;
      let children;
      try {
        children = [];
        for await (const pair of handle.entries()) children.push(pair);
      } catch {
        return; // an unreadable subtree shouldn't end the whole search
      }
      for (const [name, child] of children) {
        if (signal.cancelled || count >= MAX_HITS) return;
        if (name.toLowerCase().includes(needle)) {
          batch.push(await toEntry(dir, name, child));
          count++;
          flush();
        }
        if (child.kind === 'directory' && !name.startsWith('.')) {
          await walk(joinPath(dir, name), child);
        }
      }
    };

    try {
      if (segments(root).length) {
        await walk(root, await resolveDir(root));
      } else {
        for (const entry of roots) {
          if (entry.locked) continue;
          await walk(`/${entry.name}`, entry.handle);
        }
      }
    } catch (err) {
      flush(true);
      return fail(err, root);
    }
    flush(true);
    return ok({ count, truncated: count >= MAX_HITS, cancelled: signal.cancelled });
  };

  return { promise: run(), cancel: () => { signal.cancelled = true; } };
}

/* ================================================================ watching */

/**
 * There is no `fs.watch` in a browser, so a watched folder is polled and its
 * listing compared. Explorer's own refresh is debounced anyway, so a few
 * seconds' latency reads the same as the desktop build in practice.
 */
const WATCH_INTERVAL = 4000;
/** Past this many entries, stat every file every few seconds costs more than it's worth. */
const WATCH_STAT_LIMIT = 400;
const watchers = new Map();
const watchListeners = new Set();

/**
 * A cheap description of a directory's contents.
 *
 * Names and kinds always; sizes too, for folders small enough that statting them
 * is free — that is what catches a file being edited in place rather than added
 * or removed. A 12,000-file directory gets names only.
 */
async function signatureOf(dir) {
  const handle = await resolveDir(dir);
  const children = [];
  for await (const pair of handle.entries()) children.push(pair);

  const withSizes = children.length <= WATCH_STAT_LIMIT;
  const parts = await mapLimit(children, 24, async ([name, child]) => {
    if (child.kind === 'directory') return `${name}/`;
    if (!withSizes) return name;
    const file = await child.getFile().catch(() => ({ size: -1, lastModified: 0 }));
    return `${name}:${file.size}:${file.lastModified}`;
  });
  return parts.sort().join('|');
}

function startWatch(key, dir) {
  stopWatch(key);
  const state = { stopped: false, timer: null, previous: null };
  watchers.set(key, state);

  const tick = async () => {
    if (state.stopped) return;
    const started = Date.now();
    try {
      const next = await signatureOf(dir);
      if (state.previous !== null && next !== state.previous) {
        invalidate();
        for (const listener of watchListeners) listener({ key, dir });
      }
      state.previous = next;
    } catch {
      /* the folder went away or the grant lapsed; the next navigation reports it */
    }
    if (state.stopped) return;
    // Back off for slow directories, so polling never costs more than a tenth
    // of the time it takes.
    const elapsed = Date.now() - started;
    state.timer = setTimeout(tick, Math.max(WATCH_INTERVAL, elapsed * 10));
  };

  state.timer = setTimeout(tick, WATCH_INTERVAL);
  return ok({ started: true });
}

function stopWatch(key) {
  const state = watchers.get(key);
  if (state) {
    state.stopped = true;
    clearTimeout(state.timer);
  }
  watchers.delete(key);
  return ok();
}

/* ========================================================== sidebar model */

const QUICK_FOLDERS = [
  { name: 'Desktop', icon: 'folders/desktop' },
  { name: 'Downloads', icon: 'folders/downloads' },
  { name: 'Documents', icon: 'folders/documents' },
  { name: 'Pictures', icon: 'folders/pictures' },
  { name: 'Music', icon: 'folders/music' },
  { name: 'Movies', icon: 'folders/videos' },
  { name: 'Videos', icon: 'folders/videos' },
];

/**
 * Quick access. There are no known-folder GUIDs to ask, so we look for the
 * standard names inside the first connected folder — which is exactly right
 * when the user connected their home directory, and empty otherwise.
 */
async function quickAccess(root) {
  if (!root || root.locked) return [];
  const found = [];
  for (const candidate of QUICK_FOLDERS) {
    try {
      await root.handle.getDirectoryHandle(candidate.name);
      found.push({ name: candidate.name, path: `/${root.name}/${candidate.name}`, icon: candidate.icon, pinned: true });
    } catch {
      /* not present */
    }
  }
  // Movies and Videos are the same row on different platforms; keep one.
  return found.filter((f, i) => found.findIndex((o) => o.icon === f.icon) === i);
}

function driveList() {
  return roots.map((root) => ({
    name: root.name,
    path: `/${root.name}`,
    icon: 'devices/drives/drive',
    isSystem: false,
    locked: root.locked,
  }));
}

async function sidebar() {
  const first = roots[0] || null;
  return ok({
    model: {
      home: first ? `/${first.name}` : '',
      userName: first?.name || '',
      quick: await quickAccess(first),
      cloud: [],
      drives: driveList(),
      network: [],
      trash: first ? `/${first.name}/${TRASH_DIR}` : '',
      // Read by the navigation pane to offer a way to connect another folder.
      addRoot: { label: 'Connect a folder…' },
    },
  });
}

async function statMany(paths, extra = {}) {
  const entries = [];
  for (const path of paths) {
    const result = await statPath(path);
    if (result.ok) entries.push({ ...result.entry, ...extra });
  }
  return entries;
}

/* ============================================================== clipboard */

function readClipboardState() {
  try {
    return JSON.parse(localStorage.getItem(CLIPBOARD_KEY) || 'null') || { paths: [], cut: false };
  } catch {
    return { paths: [], cut: false };
  }
}

/* ================================================== drag-in from the OS */

/**
 * Files dropped from outside the window.
 *
 * A DataTransfer is only readable during the event, so both claims are made
 * before the first await. A drag from the desktop carries a real handle, which
 * copies a whole folder if that's what was dropped; a drag from another page
 * carries only a `File`, which is still worth writing out.
 */
function importDrop(dataTransfer, destination) {
  const claimed = [];
  for (const item of dataTransfer.items || []) {
    if (item.kind !== 'file') continue;
    claimed.push({
      handle: item.getAsFileSystemHandle?.() ?? Promise.resolve(null),
      file: item.getAsFile(),
    });
  }
  if (!claimed.length) return Promise.resolve({ ok: true, results: [], imported: 0 });

  return (async () => {
    const results = [];
    try {
      const dest = await resolveDir(destination);
      for (const claim of claimed) {
        const handle = await claim.handle.catch(() => null);
        const label = handle?.name || claim.file?.name;
        if (!handle && !claim.file) continue;
        try {
          if (handle) {
            const name = await uniqueName(dest, handle.name, handle.kind === 'directory');
            await copyInto(handle, dest, name, () => {}, { cancelled: false });
            results.push({ src: label, ok: true, path: joinPath(destination, name) });
          } else {
            const name = await uniqueName(dest, claim.file.name, false);
            const target = await dest.getFileHandle(name, { create: true });
            const writable = await target.createWritable();
            await writable.write(claim.file);
            await writable.close();
            results.push({ src: label, ok: true, path: joinPath(destination, name) });
          }
        } catch (err) {
          results.push({ src: label, ok: false, ...describe(err, label) });
        }
      }
    } catch (err) {
      return fail(err, destination);
    }
    invalidate();
    return { ok: results.every((r) => r.ok), results, imported: results.length };
  })();
}

/* ============================================================ access panel */

const rootListeners = new Set();
const emitRootsChanged = () => {
  for (const listener of rootListeners) listener({ roots: driveList() });
};

let panel = null;

function closePanel() {
  panel?.remove();
  panel = null;
}

/**
 * The one piece of UI this backend owns.
 *
 * A page cannot see a filesystem it hasn't been given, and a grant that has
 * lapsed can only be renewed from a click, so there has to be something to
 * click. It borrows the app's own dialog styling so it reads as part of the
 * window rather than as browser furniture.
 */
function showAccessPanel() {
  closePanel();
  const locked = roots.filter((r) => r.locked);

  panel = document.createElement('div');
  panel.className = 'dialog-layer';
  panel.innerHTML = `
    <div class="dialog glass glass-dialog glass--rim glass--sheen" role="dialog" aria-modal="true">
      <div class="dialog-body">
        <h2 class="dialog-title"></h2>
        <p class="dialog-text"></p>
        <p class="dialog-detail"></p>
      </div>
      <div class="dialog-foot"></div>
    </div>`;

  const title = panel.querySelector('.dialog-title');
  const text = panel.querySelector('.dialog-text');
  const detail = panel.querySelector('.dialog-detail');
  const foot = panel.querySelector('.dialog-foot');

  if (locked.length) {
    title.textContent = locked.length === 1 ? `Reconnect ${locked[0].name}` : 'Reconnect your folders';
    text.textContent = 'Your browser asks again each time you open File Explorer, so nothing can read these folders behind your back.';
  } else {
    title.textContent = 'Choose a folder to open';
    text.textContent = 'File Explorer can only see folders you hand to it. Pick one — your home folder gives you the full navigation pane — and it stays connected between visits.';
  }
  detail.textContent = 'Files are read and written directly on your machine. Nothing is uploaded.';

  const button = (label, primary, onclick) => {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = label;
    if (primary) node.dataset.primary = 'true';
    node.onclick = onclick;
    foot.append(node);
    return node;
  };

  for (const root of locked.slice(0, 3)) {
    button(`Reconnect ${root.name}`, true, async () => {
      if (await unlock(root)) {
        emitRootsChanged();
        if (!roots.some((r) => r.locked)) closePanel();
        else showAccessPanel();
      }
    });
  }

  button(locked.length ? 'Choose Another Folder…' : 'Choose Folder…', !locked.length, async () => {
    const result = await addRoot();
    if (result.ok) {
      emitRootsChanged();
      closePanel();
    }
  });

  if (roots.length) button('Not Now', false, closePanel);

  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && roots.length) closePanel();
  });
  document.body.append(panel);
  panel.querySelector('button[data-primary="true"]')?.focus();
}

/* ================================================================ install */

/** Everything the desktop does through the OS and a browser simply cannot. */
const unsupported = (what) => async () => ({ ok: false, error: `${what} needs the desktop app.` });

/**
 * Install the web backend. Returns false when the browser has no File System
 * Access API, in which case the caller should fall back to the dev mock.
 */
export async function installWebBackend() {
  if (window.explorer) return false;
  if (typeof window.showDirectoryPicker !== 'function') return false;

  loadSettings();
  await loadRoots();

  const dark = matchMedia('(prefers-color-scheme: dark)');
  const platform = navigator.userAgent.includes('Mac') ? 'darwin'
    : navigator.userAgent.includes('Win') ? 'win32' : 'linux';

  window.explorer = {
    /* environment */
    env: async () => ok({
      platform,
      web: true,
      tier: 'transparent',
      macOS: 0,
      desktop: null,
      home: roots[0] ? `/${roots[0].name}` : '/',
      userName: roots[0]?.name || '',
      fullName: '',
      hostName: location.host,
      sep: '/',
      dark: dark.matches,
      versions: { electron: null, chrome: navigator.userAgentData?.brands?.[0]?.version || '', node: null },
    }),

    /* reading */
    readDir: async (dir, opts) => {
      const result = await readDir(dir, opts);
      if (result.ok && segments(dir).length) {
        pushRecent({ path: result.path, name: nameOf(result.path), isDir: true, action: 'visited' });
      }
      return result;
    },
    stat: statPath,
    childCount: async (target) => {
      try {
        let count = 0;
        for await (const _ of (await resolveDir(target)).entries()) count++;
        return ok({ count });
      } catch {
        return ok({ count: 0 });
      }
    },
    // A page is told how much room the *origin* has, which is not the disk's
    // free space; showing a wrong capacity meter is worse than showing none.
    diskSpace: async () => ok({ space: null }),
    linkTarget: async () => ok({ target: null }),
    textPreview,
    exists: async (target) => {
      try {
        await resolve(target);
        return ok({ exists: true });
      } catch {
        return ok({ exists: false });
      }
    },
    folderSize: folderSizeJob,
    search: searchJob,

    /* writing */
    newFolder,
    newFile,
    rename: renameEntry,
    trash,
    deletePermanently,
    compress,
    createShortcut: unsupported('Creating a shortcut'),
    transfer: transferJob,

    /* sidebar & shell */
    sidebar,
    drives: async () => ok({ drives: driveList() }),
    open: openPath,
    reveal: unsupported('Revealing a file in the system file manager'),
    thumbnail,
    recents: async (limit = 20) => ok({
      entries: (await statMany((settings.recents || []).filter((r) => !r.isDir).slice(0, limit).map((r) => r.path)))
        .map((entry) => ({ ...entry, activity: 'You opened this' })),
    }),
    favorites: async () => ok({ entries: await statMany(settings.favorites || []) }),
    copyText: async (text) => {
      try {
        await navigator.clipboard.writeText(text);
        return ok();
      } catch {
        return { ok: false, error: 'Your browser blocked access to the clipboard.' };
      }
    },
    clipboardWrite: async (paths, cut) => {
      const state = { paths, cut };
      try {
        localStorage.setItem(CLIPBOARD_KEY, JSON.stringify(state));
      } catch { /* session-only */ }
      return ok({ state });
    },
    clipboardRead: async () => ok({ state: readClipboardState() }),
    openWithList: async () => ok({
      apps: [
        { name: 'New browser tab', path: 'tab' },
        { name: 'Download a copy', path: 'download' },
      ],
    }),
    openWith: async (target, app) => (app?.path === 'download' ? download(target) : openPath(target)),
    startDrag: () => {
      /* the OS drag service is Electron's; a page can't hand out real paths */
    },
    pathForFile: () => null,
    importDrop,

    /* system integration: none of it exists in a browser */
    macos: {
      status: async () => ok({ status: { supported: false } }),
      installCLI: unsupported('Installing the terminal command'),
      installQuickAction: unsupported('Installing the Finder Quick Action'),
      setOpenAtLogin: unsupported('Opening at login'),
      openFullDiskAccess: unsupported('Granting Full Disk Access'),
      openLoginItems: unsupported('Opening Login Items'),
      setHotkey: unsupported('Setting a global shortcut'),
    },

    /* settings */
    getSettings: async () => ok({ settings }),
    setSettings: async (patch) => {
      Object.assign(settings, patch);
      saveSettings();
      return ok({ settings });
    },
    toggleFavorite: async (target) => {
      const set = new Set(settings.favorites || []);
      set.has(target) ? set.delete(target) : set.add(target);
      settings.favorites = [...set];
      saveSettings();
      return ok({ favorites: settings.favorites });
    },
    togglePinned: async (item) => {
      const list = (settings.pinned || []).filter((p) => p.path !== item.path);
      if (list.length === (settings.pinned || []).length) list.push(item);
      settings.pinned = list;
      saveSettings();
      return ok({ pinned: list });
    },

    /* watching */
    watch: async (key, dir) => startWatch(key, dir),
    unwatch: async (key) => stopWatch(key),
    onWatchChanged: (handler) => {
      watchListeners.add(handler);
      return () => watchListeners.delete(handler);
    },

    /* window */
    window: {
      minimize: async () => ({ ok: false, error: 'A browser tab can’t minimise itself.' }),
      // A tab can't maximise, so Zoom and Full Screen are the same gesture here.
      toggleMaximize: async () => ok({ maximized: await toggleWebFullScreen() }),
      toggleFullScreen: async () => ok({ fullScreen: await toggleWebFullScreen() }),
      close: async () => {
        window.close();
        return ok();
      },
      isMaximized: async () => ok({ maximized: !!document.fullscreenElement }),
      newWindow: async (startPath) => {
        const url = new URL(location.href);
        url.searchParams.set('path', startPath || '/');
        window.open(url.toString(), '_blank');
        return ok();
      },
      onState: (handler) => {
        const onChange = () => handler({ maximized: !!document.fullscreenElement, fullScreen: !!document.fullscreenElement });
        document.addEventListener('fullscreenchange', onChange);
        return () => document.removeEventListener('fullscreenchange', onChange);
      },
      onFocus: (handler) => {
        const onFocus = () => handler(true);
        const onBlur = () => handler(false);
        window.addEventListener('focus', onFocus);
        window.addEventListener('blur', onBlur);
        return () => {
          window.removeEventListener('focus', onFocus);
          window.removeEventListener('blur', onBlur);
        };
      },
    },

    /* dialogs */
    messageBox: async () => ok({ response: 0 }),
    pickFolder: async () => {
      const result = await addRoot();
      if (result.ok) emitRootsChanged();
      return result;
    },

    /* events */
    onMenuCommand: () => () => {},
    onThemeChanged: (handler) => {
      const onChange = (event) => handler({ dark: event.matches });
      dark.addEventListener('change', onChange);
      return () => dark.removeEventListener('change', onChange);
    },

    /* web-only: connected folders */
    connectFolder: async () => {
      const result = await addRoot();
      if (result.ok) emitRootsChanged();
      return result;
    },
    forgetFolder: async (path) => {
      const root = rootFor(path);
      if (!root) return { ok: false, error: 'That folder isn’t connected.' };
      const result = await removeRoot(root.id);
      emitRootsChanged();
      return result;
    },
    onRootsChanged: (handler) => {
      rootListeners.add(handler);
      return () => rootListeners.delete(handler);
    },
    /** Blob URL for a preview, since a page can't load `file://`. */
    mediaURL: async (path) => {
      try {
        return ok({ url: await blobURL(path) });
      } catch (err) {
        return fail(err, path);
      }
    },
    requestAccess: showAccessPanel,
  };

  document.documentElement.dataset.web = 'true';

  // Nothing is browsable until a folder is connected, and a lapsed grant can
  // only be renewed from a click, so ask on the way in rather than letting the
  // window open onto a permission error.
  if (!roots.length || roots.every((r) => r.locked)) {
    requestAnimationFrame(showAccessPanel);
  }

  console.info(`[explorer] web backend ready — ${roots.length} connected folder(s)`);
  return true;
}
