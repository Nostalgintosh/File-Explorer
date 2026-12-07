/**
 * File operations: create, rename, copy, move, delete, compress.
 *
 * Explorer's semantics, reproduced deliberately:
 *   - Copying into a folder that already has the name yields "name (2)", not an error.
 *   - Copy/move report byte-level progress so the transfer dialog can animate.
 *   - Delete goes to the platform trash unless the caller asks for a hard delete.
 */
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { humanError } from './fs-service.js';

const run = promisify(execFile);

/**
 * Explorer's collision naming: `report.txt` -> `report (2).txt` -> `report (3).txt`.
 * Folders get the suffix after the whole name since they have no extension.
 */
export async function uniquePath(dir, name, isDir = false) {
  const dot = isDir ? -1 : name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let candidate = path.join(dir, name);
  let n = 2;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      await fsp.access(candidate);
    } catch {
      return candidate; // free
    }
    candidate = path.join(dir, `${stem} (${n})${ext}`);
    n++;
  }
}

/** Names Explorer refuses. We enforce the same set so behaviour matches. */
const ILLEGAL = /[\\/:*?"<>|]/;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

export function validateName(name) {
  if (!name || !name.trim()) return 'Please type a file name.';
  if (name === '.' || name === '..') return 'That name is reserved.';
  if (ILLEGAL.test(name)) return 'A file name can’t contain any of the following characters:  \\ / : * ? " < > |';
  if (RESERVED.test(name)) return 'That name is reserved by the system.';
  if (name.length > 255) return 'That file name is too long.';
  return null;
}

export async function createFolder(parent, name = 'New folder') {
  const bad = validateName(name);
  if (bad) return { ok: false, error: bad };
  try {
    const target = await uniquePath(parent, name, true);
    await fsp.mkdir(target);
    return { ok: true, path: target };
  } catch (err) {
    return { ok: false, error: humanError(err, parent) };
  }
}

export async function createFile(parent, name = 'New Text Document.txt', contents = '') {
  const bad = validateName(name);
  if (bad) return { ok: false, error: bad };
  try {
    const target = await uniquePath(parent, name, false);
    await fsp.writeFile(target, contents);
    return { ok: true, path: target };
  } catch (err) {
    return { ok: false, error: humanError(err, parent) };
  }
}

export async function rename(from, newName) {
  const bad = validateName(newName);
  if (bad) return { ok: false, error: bad };
  const to = path.join(path.dirname(from), newName);
  if (to === from) return { ok: true, path: from };
  try {
    // A case-only rename on a case-insensitive volume needs a two-step shuffle.
    if (to.toLowerCase() === from.toLowerCase()) {
      const temp = path.join(path.dirname(from), `.${path.basename(from)}.${Date.now()}.tmp`);
      await fsp.rename(from, temp);
      await fsp.rename(temp, to);
    } else {
      try {
        await fsp.access(to);
        return { ok: false, error: `There is already a file with the name "${newName}" in this location.` };
      } catch {
        await fsp.rename(from, to);
      }
    }
    return { ok: true, path: to };
  } catch (err) {
    return { ok: false, error: humanError(err, from) };
  }
}

/** Total bytes of a set of paths, so a transfer can show a real percentage. */
async function measure(paths, signal) {
  let bytes = 0;
  let count = 0;
  const stack = [...paths];
  while (stack.length) {
    if (signal?.cancelled) break;
    const p = stack.pop();
    let st;
    try {
      st = await fsp.lstat(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      try {
        for (const d of await fsp.readdir(p)) {
          if (signal?.cancelled) break;
          stack.push(path.join(p, d));
        }
      } catch {
        /* skip unreadable */
      }
    } else {
      bytes += st.size;
      count++;
    }
  }
  return { bytes, count };
}

/**
 * Copy one file with streamed progress. Node's `cp` is faster but opaque —
 * we want the byte counter to move for the transfer dialog.
 */
async function copyFileStreaming(from, to, onBytes, signal) {
  const st = await fsp.lstat(from);
  const read = fs.createReadStream(from);
  read.on('data', (chunk) => onBytes(chunk.length));
  await pipeline(read, fs.createWriteStream(to), {
    signal: signal?.abortController?.signal,
  });
  await fsp.utimes(to, st.atime, st.mtime).catch(() => {});
  await fsp.chmod(to, st.mode).catch(() => {});
}

/** Recursively copy `from` to `to`, streaming progress for every file. */
async function copyTree(from, to, onBytes, signal) {
  if (signal?.cancelled) return;
  const st = await fsp.lstat(from);

  if (st.isSymbolicLink()) {
    const link = await fsp.readlink(from);
    await fsp.symlink(link, to).catch(() => {});
    return;
  }
  if (st.isDirectory()) {
    await fsp.mkdir(to, { recursive: true });
    for (const d of await fsp.readdir(from)) {
      if (signal?.cancelled) return;
      await copyTree(path.join(from, d), path.join(to, d), onBytes, signal);
    }
    await fsp.chmod(to, st.mode).catch(() => {});
    return;
  }
  if (!st.isFile()) {
    // A FIFO or socket would block a read stream forever; Explorer skips devices too.
    throw Object.assign(new Error(`${path.basename(from)} is a special file and can’t be copied.`), { code: 'ESPECIAL' });
  }
  await copyFileStreaming(from, to, onBytes, signal);
}

/**
 * Copy or move a set of paths into `destDir`.
 * @param {'copy'|'move'} mode
 * @param {string[]} sources
 * @param {string} destDir
 * @param {(p: {done: number, total: number, count: number, index: number, name: string}) => void} onProgress
 * @param {{cancelled: boolean}} signal
 */
export async function transfer(mode, sources, destDir, onProgress, signal = { cancelled: false }) {
  const { bytes: total, count } = await measure(sources, signal);
  let done = 0;
  let lastTick = 0;
  const results = [];

  const tick = (name, index, force = false) => {
    const now = Date.now();
    if (!force && now - lastTick < 80) return;
    lastTick = now;
    onProgress?.({ done, total, count, index, name });
  };

  for (let i = 0; i < sources.length; i++) {
    if (signal.cancelled) break;
    const src = sources[i];
    const name = path.basename(src);
    let dest = null;
    try {
      const st = await fsp.lstat(src);

      // Refuse to copy a folder into itself — Explorer blocks this too.
      if (st.isDirectory() && (destDir === src || destDir.startsWith(src + path.sep))) {
        results.push({ src, ok: false, error: `You can’t copy "${name}" into itself.` });
        continue;
      }

      // Moving something into the folder it already lives in changes nothing;
      // without this it would be renamed to "name (2)".
      if (mode === 'move' && path.resolve(path.dirname(src)) === path.resolve(destDir)) {
        results.push({ src, ok: true, path: src, unchanged: true });
        continue;
      }

      dest = await uniquePath(destDir, name, st.isDirectory());

      if (mode === 'move') {
        try {
          // Same-volume moves are a cheap rename; count the bytes as instant.
          await fsp.rename(src, dest);
          done += st.isDirectory() ? 0 : st.size;
          tick(name, i, true);
          results.push({ src, ok: true, path: dest });
          continue;
        } catch (err) {
          if (err.code !== 'EXDEV') throw err;
          // Cross-device: fall through to copy-then-delete.
        }
      }

      await copyTree(src, dest, (n) => {
        done += n;
        tick(name, i);
      }, signal);

      if (signal.cancelled) {
        await fsp.rm(dest, { recursive: true, force: true }).catch(() => {});
        break;
      }
      if (mode === 'move') await fsp.rm(src, { recursive: true, force: true });
      tick(name, i, true);
      results.push({ src, ok: true, path: dest });
    } catch (err) {
      if (signal.cancelled) {
        if (dest) await fsp.rm(dest, { recursive: true, force: true }).catch(() => {});
        break;
      }
      results.push({ src, ok: false, error: err.code === 'ESPECIAL' ? err.message : humanError(err, src) });
    }
  }

  onProgress?.({ done, total, count, index: sources.length, name: '', finished: true });
  return { ok: results.every((r) => r.ok), results, cancelled: signal.cancelled };
}

/** Send to the platform trash (Recycle Bin). */
export async function trash(paths) {
  // Imported here so the rest of this module can be tested under plain Node.
  const { shell } = await import('electron');
  const results = [];
  for (const p of paths) {
    try {
      await shell.trashItem(p);
      results.push({ path: p, ok: true });
    } catch (err) {
      results.push({ path: p, ok: false, error: humanError(err, p) });
    }
  }
  return { ok: results.every((r) => r.ok), results };
}

/** Shift+Delete: permanent removal, no trash. */
export async function deletePermanently(paths) {
  const results = [];
  for (const p of paths) {
    try {
      await fsp.rm(p, { recursive: true, force: true });
      results.push({ path: p, ok: true });
    } catch (err) {
      results.push({ path: p, ok: false, error: humanError(err, p) });
    }
  }
  return { ok: results.every((r) => r.ok), results };
}

/**
 * "Compress to ZIP file" — shells out to the system `zip`, which exists on
 * macOS by default and on essentially every Linux desktop.
 *
 * Items are added relative to their own parent folder, so the archive holds
 * `report.txt` rather than `/Users/me/Documents/report.txt` — even when the
 * selection comes from search results spread across several folders.
 */
export async function compress(paths, destDir) {
  if (!paths.length) return { ok: false, error: 'Nothing to compress.' };
  // Explorer names the archive after a single item (a file minus its extension,
  // a folder in full), or after the containing folder for several.
  let base;
  if (paths.length === 1) {
    const only = paths[0];
    let isDir = false;
    try {
      isDir = (await fsp.stat(only)).isDirectory();
    } catch {
      /* fall through with the file rule */
    }
    base = isDir ? path.basename(only) : path.basename(only).replace(/\.[^.]+$/, '') || path.basename(only);
  } else {
    base = path.basename(destDir) || 'Archive';
  }
  const out = await uniquePath(destDir, `${base}.zip`, false);

  const byParent = new Map();
  for (const p of paths) {
    const parent = path.dirname(p);
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(path.basename(p));
  }
  try {
    // `zip` appends to an existing archive, so each parent folder is one pass.
    // -y stores symlinks as links instead of following them into loops.
    for (const [parent, names] of byParent) {
      await run('zip', ['-r', '-q', '-y', out, '--', ...names], { cwd: parent, maxBuffer: 16 * 1024 * 1024 });
    }
    return { ok: true, path: out };
  } catch (err) {
    await fsp.rm(out, { force: true }).catch(() => {});
    return { ok: false, error: `Couldn’t compress these items. ${err.stderr?.toString().trim() || err.message}` };
  }
}

/** Archive types Extract All understands. */
export const EXTRACTABLE = /\.zip$/i;

/**
 * "Extract All" — unpack a .zip into a new folder named after it, next to it
 * (or inside `destDir` when given), never overwriting anything already there.
 */
export async function extract(archive, destDir = path.dirname(archive)) {
  if (!EXTRACTABLE.test(archive)) return { ok: false, error: `${path.basename(archive)} isn’t a ZIP file.` };
  const stem = path.basename(archive).replace(EXTRACTABLE, '') || 'Extracted';
  const target = await uniquePath(destDir, stem, true);
  try {
    await fsp.mkdir(target, { recursive: true });
    if (process.platform === 'darwin') {
      // ditto keeps resource forks and extended attributes intact.
      await run('ditto', ['-x', '-k', archive, target], { maxBuffer: 16 * 1024 * 1024 });
    } else {
      await run('unzip', ['-q', '-n', archive, '-d', target], { maxBuffer: 16 * 1024 * 1024 });
    }
    // An archive that wraps everything in one folder of the same name shouldn't
    // produce "report/report/…": lift the single child up a level.
    const children = (await fsp.readdir(target)).filter((n) => n !== '__MACOSX');
    if (children.length === 1 && children[0] === stem) {
      const inner = path.join(target, stem);
      if ((await fsp.stat(inner)).isDirectory()) {
        const temp = `${target}.extracting-${Date.now()}`;
        await fsp.rename(inner, temp);
        await fsp.rm(target, { recursive: true, force: true });
        await fsp.rename(temp, target);
      }
    }
    await fsp.rm(path.join(target, '__MACOSX'), { recursive: true, force: true }).catch(() => {});
    return { ok: true, path: target };
  } catch (err) {
    await fsp.rm(target, { recursive: true, force: true }).catch(() => {});
    const detail = err.stderr?.toString().trim();
    return { ok: false, error: `Couldn’t extract ${path.basename(archive)}. ${detail || humanError(err, archive)}` };
  }
}

/** Create a symlink — the closest POSIX analogue of a Windows shortcut. */
export async function createShortcut(target, destDir) {
  try {
    const link = await uniquePath(destDir, `${path.basename(target)} - Shortcut`, false);
    await fsp.symlink(target, link);
    return { ok: true, path: link };
  } catch (err) {
    return { ok: false, error: humanError(err, target) };
  }
}
