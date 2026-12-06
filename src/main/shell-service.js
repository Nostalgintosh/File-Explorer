/**
 * Shell integration: thumbnails, opening files, the Home page's Recent list.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { shell, nativeImage, clipboard } from 'electron';
import { IS_MAC } from './platform.js';
import * as store from './store.js';

const HOME = os.homedir();

/** Extensions we can hand straight to an <img> without any conversion. */
const WEB_IMAGES = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif']);
/** Things macOS's QuickLook can render but a browser cannot. */
const QL_THUMBNAILS = new Set([
  'pdf', 'heic', 'heif', 'tiff', 'tif', 'psd', 'ai', 'sketch', 'raw', 'cr2', 'nef', 'arw', 'dng',
  'mov', 'mp4', 'm4v', 'avi', 'mkv', 'webm', 'docx', 'xlsx', 'pptx', 'pages', 'numbers', 'key',
]);

const thumbCache = new Map(); // path -> { mtime, dataUrl }
const MAX_CACHE = 600;

/**
 * A thumbnail for `target`, as a data URL, or null when there isn't one.
 * Web-native images are returned as a plain file URL — no decode round trip.
 */
export async function thumbnail(target, size = 256) {
  const ext = path.extname(target).slice(1).toLowerCase();

  if (WEB_IMAGES.has(ext)) {
    return { kind: 'file', url: pathToFileURL(target) };
  }
  if (!IS_MAC || !QL_THUMBNAILS.has(ext)) return null;

  try {
    const st = await fsp.lstat(target);
    const hit = thumbCache.get(target);
    if (hit && hit.mtime === st.mtimeMs) return { kind: 'data', url: hit.dataUrl };

    const image = await nativeImage.createThumbnailFromPath(target, { width: size, height: size });
    if (image.isEmpty()) return null;
    const dataUrl = image.toDataURL();

    if (thumbCache.size >= MAX_CACHE) thumbCache.delete(thumbCache.keys().next().value);
    thumbCache.set(target, { mtime: st.mtimeMs, dataUrl });
    return { kind: 'data', url: dataUrl };
  } catch {
    return null;
  }
}

/** file:// URL with each segment encoded, so spaces and # survive. */
export function pathToFileURL(p) {
  return 'file://' + p.split('/').map(encodeURIComponent).join('/');
}

/** Open with the OS default handler. Returns an Explorer-style error string on failure. */
export async function openPath(target) {
  const err = await shell.openPath(target);
  if (err) return { ok: false, error: err };
  try {
    const st = await fsp.lstat(target);
    store.pushRecent({ path: target, name: path.basename(target), isDir: st.isDirectory(), action: 'opened' });
  } catch {
    /* recents are best-effort */
  }
  return { ok: true };
}

export function revealInOS(target) {
  shell.showItemInFolder(target);
  return { ok: true };
}

/**
 * The Home page's Recent list.
 *
 * Windows sources this from the shell's recent-items store. We blend two things:
 * files this app has actually opened, and the most recently modified files in
 * the user's own folders — which is what makes Home look alive on first launch.
 */
export async function recentFiles(limit = 24) {
  const own = store.get().recents.filter((r) => !r.isDir);
  const seen = new Set(own.map((r) => r.path));
  const results = [];

  for (const r of own) {
    try {
      const st = await fsp.lstat(r.path);
      results.push({
        name: path.basename(r.path),
        path: r.path,
        isDir: false,
        size: st.size,
        mtime: st.mtimeMs,
        atime: r.at,
        ext: path.extname(r.path).slice(1).toLowerCase(),
        activity: r.action === 'opened' ? 'You opened this' : 'You edited this',
      });
    } catch {
      /* file is gone; drop it silently */
    }
  }

  // Top up from the user's document folders, newest first.
  const roots = ['Desktop', 'Documents', 'Downloads', 'Pictures'].map((d) => path.join(HOME, d));
  const harvested = [];
  for (const root of roots) {
    let dirents;
    try {
      dirents = await fsp.readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of dirents) {
      if (d.name.startsWith('.') || !d.isFile()) continue;
      const full = path.join(root, d.name);
      if (seen.has(full)) continue;
      try {
        const st = await fsp.lstat(full);
        harvested.push({
          name: d.name,
          path: full,
          isDir: false,
          size: st.size,
          mtime: st.mtimeMs,
          atime: st.atimeMs,
          ext: path.extname(d.name).slice(1).toLowerCase(),
          activity: 'You edited this',
        });
      } catch {
        /* ignore */
      }
    }
  }
  harvested.sort((a, b) => b.mtime - a.mtime);
  return [...results, ...harvested].slice(0, limit);
}

/** Favorites and pinned folders for Home's tabs. */
export async function favoriteFiles() {
  const out = [];
  for (const p of store.get().favorites) {
    try {
      const st = await fsp.lstat(p);
      out.push({
        name: path.basename(p),
        path: p,
        isDir: st.isDirectory(),
        size: st.isDirectory() ? 0 : st.size,
        mtime: st.mtimeMs,
        atime: st.atimeMs,
        ext: path.extname(p).slice(1).toLowerCase(),
        activity: 'You favorited this',
      });
    } catch {
      /* stale favorite */
    }
  }
  return out;
}

/* ---------------------------------------------------------------- clipboard */

/**
 * Explorer's clipboard carries a list of paths plus whether it was a cut.
 * We mirror that with the OS text clipboard (newline-separated paths, which
 * other apps understand) alongside an in-process record of the operation.
 */
let clipboardState = { paths: [], cut: false };

export function writeClipboard(paths, cut = false) {
  clipboardState = { paths: [...paths], cut };
  clipboard.writeText(paths.join('\n'));
  return clipboardState;
}

export function readClipboard() {
  // If another app has since written to the clipboard, prefer whatever paths
  // it put there so Cmd+C in Finder then Cmd+V here does the obvious thing.
  const text = clipboard.readText();
  const known = clipboardState.paths.join('\n');
  if (text && text !== known) {
    const candidates = text.split('\n').map((s) => s.trim()).filter(Boolean);
    if (candidates.length && candidates.every((p) => p.startsWith('/'))) {
      return { paths: candidates, cut: false, external: true };
    }
  }
  return { ...clipboardState, external: false };
}

export function clearClipboardCut() {
  clipboardState.cut = false;
}

export function copyTextToClipboard(text) {
  clipboard.writeText(text);
  return { ok: true };
}

/* ------------------------------------------------------------- open with */

/**
 * Applications that can open `target`.
 *
 * macOS has a real answer via LaunchServices; we read it with `mdls`/`lsregister`
 * indirectly by asking for the default handler and listing /Applications. Linux
 * reads .desktop files from the XDG data dirs.
 */
export async function openWithCandidates(target) {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const ext = path.extname(target).slice(1).toLowerCase();

  if (IS_MAC) {
    try {
      // Swift's LaunchServices bridge is the only reliable list; fall back to
      // scanning /Applications when it isn't available.
      const script = `
        use framework "AppKit"
        use scripting additions
        set theURL to current application's |NSURL|'s fileURLWithPath:"${target.replace(/"/g, '\\"')}"
        set theApps to current application's NSWorkspace's sharedWorkspace()'s URLsForApplicationsToOpenURL:theURL
        set out to {}
        repeat with a in theApps
          set end of out to (a's |path|() as text)
        end repeat
        return out
      `;
      const { stdout } = await run('osascript', ['-l', 'AppleScript', '-e', script], { timeout: 4000 });
      const apps = stdout
        .trim()
        .split(', ')
        .map((p) => p.trim())
        .filter((p) => p.endsWith('.app'))
        .map((p) => ({ name: path.basename(p, '.app'), path: p }));
      if (apps.length) return apps;
    } catch {
      /* fall through to the directory scan */
    }
    const apps = [];
    for (const dir of ['/Applications', '/System/Applications', path.join(HOME, 'Applications')]) {
      for (const name of await safeReaddir(dir)) {
        if (name.endsWith('.app')) apps.push({ name: name.replace(/\.app$/, ''), path: path.join(dir, name) });
      }
    }
    return apps.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 40);
  }

  // Linux: parse .desktop entries that declare a matching MIME type.
  const apps = [];
  const dirs = [
    '/usr/share/applications',
    '/usr/local/share/applications',
    path.join(process.env.XDG_DATA_HOME || path.join(HOME, '.local', 'share'), 'applications'),
  ];
  for (const dir of dirs) {
    for (const name of await safeReaddir(dir)) {
      if (!name.endsWith('.desktop')) continue;
      try {
        const raw = await fsp.readFile(path.join(dir, name), 'utf8');
        if (raw.includes('NoDisplay=true')) continue;
        const label = raw.match(/^Name=(.+)$/m)?.[1];
        const exec = raw.match(/^Exec=(.+)$/m)?.[1];
        if (label && exec) apps.push({ name: label, path: path.join(dir, name), exec: exec.replace(/%[fFuU]/g, '').trim() });
      } catch {
        /* unreadable desktop file */
      }
    }
  }
  return apps.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 40);
}

async function safeReaddir(dir) {
  try {
    return await fsp.readdir(dir);
  } catch {
    return [];
  }
}

/** Open `target` with a specific application. */
export async function openWith(target, app) {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  try {
    if (IS_MAC) await run('open', ['-a', app.path, target]);
    else if (app.exec) await run('sh', ['-c', `${app.exec} "${target.replace(/"/g, '\\"')}" &`]);
    else await shell.openPath(target);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `Couldn’t open with ${app.name}. ${err.message}` };
  }
}
