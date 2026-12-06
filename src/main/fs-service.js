/**
 * Directory reading and file metadata.
 *
 * Everything here returns plain serialisable objects, because it all crosses
 * the IPC boundary. Dates become epoch millis; anything that can throw per-entry
 * (a broken symlink, a permission-denied subdirectory) degrades to a partial
 * entry rather than failing the whole listing.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

/** Read a directory in parallel batches so a 50k-entry folder doesn't stall. */
const STAT_BATCH = 256;

/**
 * A file entry as the renderer sees it.
 * @typedef {object} Entry
 * @property {string} name
 * @property {string} path
 * @property {boolean} isDir
 * @property {boolean} isLink   - symlink (Windows calls these shortcuts)
 * @property {boolean} hidden
 * @property {number} size      - bytes; 0 for directories
 * @property {number} mtime     - epoch ms, "Date modified"
 * @property {number} birthtime - epoch ms, "Date created"
 * @property {number} atime     - epoch ms, "Date accessed"
 * @property {string} ext       - lowercase extension without the dot
 * @property {boolean} [broken] - link target missing / stat failed
 */

/** Hidden on POSIX means a leading dot; we also honour macOS's hidden flag. */
function isHidden(name, stats) {
  if (name.startsWith('.')) return true;
  // UF_HIDDEN = 0x8000 in st_flags. Node exposes it on Darwin/BSD only.
  if (typeof stats?.flags === 'number' && (stats.flags & 0x8000) !== 0) return true;
  return false;
}

function extOf(name, isDir) {
  if (isDir) return '';
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

/** Turn a dirent + stats into a wire-safe Entry. */
function toEntry(dir, dirent, stats, linkStats) {
  const name = dirent.name;
  const full = path.join(dir, name);
  const isLink = linkStats ? linkStats.isSymbolicLink() : dirent.isSymbolicLink();
  const s = stats ?? linkStats;
  const isDir = s ? s.isDirectory() : dirent.isDirectory();

  return {
    name,
    path: full,
    isDir,
    isLink,
    hidden: isHidden(name, linkStats ?? stats),
    size: s && !isDir ? s.size : 0,
    mtime: s ? s.mtimeMs : 0,
    birthtime: s ? s.birthtimeMs : 0,
    atime: s ? s.atimeMs : 0,
    ext: extOf(name, isDir),
    broken: !stats && !!linkStats,
  };
}

/**
 * List a directory.
 * @param {string} dir
 * @param {{ showHidden?: boolean }} [opts]
 * @returns {Promise<{ path: string, entries: Entry[], error?: string, code?: string }>}
 */
export async function readDirectory(dir, opts = {}) {
  const target = path.resolve(dir);
  let dirents;
  try {
    dirents = await fsp.readdir(target, { withFileTypes: true });
  } catch (err) {
    // The code travels with the message: EPERM on macOS is a TCC refusal the
    // renderer can offer a real remedy for, and "Try again" on its own can't.
    return { path: target, entries: [], error: humanError(err, target), code: err.code || '' };
  }

  const entries = [];
  for (let i = 0; i < dirents.length; i += STAT_BATCH) {
    const slice = dirents.slice(i, i + STAT_BATCH);
    const settled = await Promise.all(
      slice.map(async (d) => {
        const full = path.join(target, d.name);
        // lstat describes the link itself; stat follows it. We want both so we
        // can show a shortcut emblem AND the target's real size/type.
        let linkStats = null;
        let stats = null;
        try {
          linkStats = await fsp.lstat(full);
        } catch {
          return null;
        }
        if (linkStats.isSymbolicLink()) {
          try {
            stats = await fsp.stat(full);
          } catch {
            stats = null; // dangling link
          }
        } else {
          stats = linkStats;
        }
        return toEntry(target, d, stats, linkStats);
      })
    );
    for (const e of settled) if (e) entries.push(e);
  }

  const visible = opts.showHidden ? entries : entries.filter((e) => !e.hidden);
  return { path: target, entries: visible };
}

/** Stat a single path, for the details pane and property sheets. */
export async function statPath(target) {
  try {
    const linkStats = await fsp.lstat(target);
    let stats = linkStats;
    if (linkStats.isSymbolicLink()) {
      try {
        stats = await fsp.stat(target);
      } catch {
        stats = linkStats;
      }
    }
    const name = path.basename(target) || target;
    return {
      ok: true,
      entry: {
        name,
        path: target,
        isDir: stats.isDirectory(),
        isLink: linkStats.isSymbolicLink(),
        hidden: isHidden(name, linkStats),
        size: stats.isDirectory() ? 0 : stats.size,
        mtime: stats.mtimeMs,
        birthtime: stats.birthtimeMs,
        atime: stats.atimeMs,
        ext: extOf(name, stats.isDirectory()),
        mode: stats.mode,
      },
    };
  } catch (err) {
    return { ok: false, error: humanError(err, target), code: err.code || '' };
  }
}

/**
 * Recursively total a folder's size and item count.
 * Reports progress so the details pane can count up live, the way Explorer does.
 * Bails out at `deadline` so a click on `/` doesn't pin a core forever.
 */
export async function folderSize(target, onProgress, deadline = 15000, signal = { cancelled: false }) {
  const started = Date.now();
  let bytes = 0;
  let files = 0;
  let folders = 0;
  let truncated = false;
  const stack = [target];
  let lastTick = 0;

  while (stack.length) {
    if (signal.cancelled) break;
    if (Date.now() - started > deadline) {
      truncated = true;
      break;
    }
    const dir = stack.pop();
    let dirents;
    try {
      dirents = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue; // unreadable subtree: skip, don't abort
    }
    for (const d of dirents) {
      if (signal.cancelled) break;
      const full = path.join(dir, d.name);
      if (d.isDirectory() && !d.isSymbolicLink()) {
        folders++;
        stack.push(full);
      } else if (d.isFile()) {
        files++;
        try {
          bytes += (await fsp.lstat(full)).size;
        } catch {
          /* vanished mid-walk */
        }
      }
    }
    const now = Date.now();
    if (onProgress && now - lastTick > 120) {
      lastTick = now;
      onProgress({ bytes, files, folders, done: false });
    }
  }
  const result = { bytes, files, folders, done: true, truncated, cancelled: signal.cancelled };
  onProgress?.(result);
  return result;
}

/** Count immediate children — cheap enough to run for a whole listing. */
export async function childCount(target) {
  try {
    return (await fsp.readdir(target)).length;
  } catch {
    return null;
  }
}

/** Free/total bytes for the volume holding `target`. */
export async function diskSpace(target) {
  try {
    const s = await fsp.statfs(target);
    return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  } catch {
    return null;
  }
}

/** Where a symlink points, resolved to an absolute path. */
export async function linkTarget(target) {
  try {
    const raw = await fsp.readlink(target);
    return path.resolve(path.dirname(target), raw);
  } catch {
    return null;
  }
}

/**
 * Recursive name search under `root`, streaming matches back as they're found.
 * Explorer searches as you type; so do we, with a cap to stay responsive.
 */
export async function search(root, query, onBatch, { limit = 2000, deadline = 20000, showHidden = false, signal = { cancelled: false } } = {}) {
  const needle = query.toLowerCase();
  const started = Date.now();
  const stack = [root];
  let found = 0;
  let batch = [];

  const flush = () => {
    if (batch.length) {
      onBatch(batch);
      batch = [];
    }
  };

  while (stack.length && found < limit && !signal.cancelled) {
    if (Date.now() - started > deadline) break;
    const dir = stack.pop();
    let dirents;
    try {
      dirents = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of dirents) {
      if (signal.cancelled) break;
      if (!showHidden && d.name.startsWith('.')) continue;
      const full = path.join(dir, d.name);
      if (d.isDirectory() && !d.isSymbolicLink()) stack.push(full);
      if (d.name.toLowerCase().includes(needle)) {
        try {
          const st = await fsp.lstat(full);
          batch.push(toEntry(dir, d, st, st));
          if (++found >= limit) break;
        } catch {
          /* ignore */
        }
      }
    }
    if (batch.length >= 40) flush();
  }
  flush();
  return { done: true, count: found, truncated: found >= limit, cancelled: signal.cancelled };
}

/** Turn errno codes into the kind of sentence Explorer would show. */
export function humanError(err, target) {
  const name = target ? path.basename(target) || target : 'this item';
  switch (err.code) {
    case 'ENOENT':
      return `${name} isn't accessible. It may have been moved or deleted.`;
    case 'EACCES':
    case 'EPERM':
      return `You don't currently have permission to access ${name}.`;
    case 'ENOTDIR':
      return `${name} is not a folder.`;
    case 'EBUSY':
      return `${name} is in use by another program.`;
    case 'ENOSPC':
      return 'There is not enough space on the disk.';
    case 'EEXIST':
      return `${name} already exists in this location.`;
    case 'EISDIR':
      return `${name} is a folder.`;
    case 'EMFILE':
    case 'ENFILE':
      return 'Too many files are open. Close some windows and try again.';
    default:
      return err.message || String(err);
  }
}

/** Read a text file for the preview pane, capped so we never slurp a 2GB log. */
export async function readTextPreview(target, maxBytes = 256 * 1024) {
  try {
    const handle = await fsp.open(target, 'r');
    try {
      const { size } = await handle.stat();
      const len = Math.min(size, maxBytes);
      const buf = Buffer.alloc(len);
      await handle.read(buf, 0, len, 0);
      return { ok: true, text: buf.toString('utf8'), truncated: size > maxBytes, size };
    } finally {
      await handle.close();
    }
  } catch (err) {
    return { ok: false, error: humanError(err, target) };
  }
}

export const HOME = os.homedir();
