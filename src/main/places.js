/**
 * The navigation pane's contents: Quick access, This PC, drives, Network.
 *
 * Windows gets these from shell known-folder GUIDs. We reconstruct the same
 * shape from XDG user dirs on Linux and the standard ~/ layout on macOS, so the
 * sidebar reads identically on both.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { IS_MAC, IS_LINUX } from './platform.js';
import { diskSpace } from './fs-service.js';
import { cloudFolders } from './cloud.js';

const exec = promisify(execFile);
const HOME = os.homedir();

const exists = async (p) => {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
};

/**
 * XDG user dirs, which is where a Linux desktop actually keeps Documents etc.
 * Falls back to the English defaults when the config is absent.
 */
async function xdgUserDirs() {
  const out = {};
  try {
    const raw = await fsp.readFile(path.join(HOME, '.config', 'user-dirs.dirs'), 'utf8');
    for (const line of raw.split('\n')) {
      const m = line.match(/^XDG_(\w+)_DIR="(.+)"$/);
      if (m) out[m[1]] = m[2].replace('$HOME', HOME);
    }
  } catch {
    /* no XDG config; defaults below */
  }
  return out;
}

/**
 * Quick access / pinned folders. `icon` names map into assets/icons/folders/.
 */
export async function quickAccess() {
  const xdg = IS_LINUX ? await xdgUserDirs() : {};
  const pick = (key, fallback) => xdg[key] || path.join(HOME, fallback);

  const candidates = [
    { name: 'Desktop', path: pick('DESKTOP', 'Desktop'), icon: 'folders/desktop', pinned: true },
    { name: 'Downloads', path: pick('DOWNLOAD', 'Downloads'), icon: 'folders/downloads', pinned: true },
    { name: 'Documents', path: pick('DOCUMENTS', 'Documents'), icon: 'folders/documents', pinned: true },
    { name: 'Pictures', path: pick('PICTURES', 'Pictures'), icon: 'folders/pictures', pinned: true },
    { name: 'Music', path: pick('MUSIC', 'Music'), icon: 'folders/music', pinned: true },
    { name: 'Videos', path: pick('VIDEOS', IS_MAC ? 'Movies' : 'Videos'), icon: 'folders/videos', pinned: true },
  ];

  const live = [];
  for (const c of candidates) if (await exists(c.path)) live.push(c);
  return live;
}

async function safeReaddir(dir) {
  try {
    return await fsp.readdir(dir);
  } catch {
    return [];
  }
}

/**
 * Mounted volumes, as "This PC" would list them.
 * The boot volume is always first and gets the Windows-logo drive icon.
 */
export async function drives() {
  const list = [];

  const add = async (name, target, icon, isSystem = false) => {
    const space = await diskSpace(target);
    list.push({ name, path: target, icon, isSystem, ...(space || {}) });
  };

  if (IS_MAC) {
    await add('Macintosh HD', '/', 'devices/drives/windows', true);
    for (const v of await safeReaddir('/Volumes')) {
      const full = path.join('/Volumes', v);
      try {
        const st = await fsp.lstat(full);
        // /Volumes contains a symlink back to / for the boot disk; skip it.
        if (st.isSymbolicLink()) continue;
        await add(v, full, 'devices/drives/drive');
      } catch {
        /* unmounted mid-scan */
      }
    }
  } else if (IS_LINUX) {
    await add('System', '/', 'devices/drives/windows', true);
    const roots = [`/media/${os.userInfo().username}`, '/media', '/mnt', `/run/media/${os.userInfo().username}`];
    const seen = new Set(['/']);
    for (const root of roots) {
      for (const v of await safeReaddir(root)) {
        const full = path.join(root, v);
        if (seen.has(full)) continue;
        seen.add(full);
        try {
          if ((await fsp.lstat(full)).isDirectory()) await add(v, full, 'devices/drives/drive');
        } catch {
          /* ignore */
        }
      }
    }
  }
  return list;
}

/** Network shares. Best-effort — we list what's already mounted. */
export async function networkPlaces() {
  const out = [];
  if (IS_MAC) {
    // SMB/AFP mounts land in /Volumes; `mount` tells us which are remote.
    try {
      const { stdout } = await exec('mount', [], { timeout: 2000 });
      for (const line of stdout.split('\n')) {
        const m = line.match(/^\/\/[^ ]+ on (.+?) \(/);
        if (m) out.push({ name: path.basename(m[1]), path: m[1], icon: 'folders/network' });
      }
    } catch {
      /* ignore */
    }
  } else if (IS_LINUX) {
    const gvfs = path.join('/run/user', String(process.getuid?.() ?? 1000), 'gvfs');
    for (const v of await safeReaddir(gvfs)) {
      out.push({ name: v.replace(/^smb-share:/, '').replace(/,/g, ' '), path: path.join(gvfs, v), icon: 'folders/network' });
    }
  }
  return out;
}

/** Where the platform's trash actually lives, so we can browse the Recycle Bin. */
export function trashPath() {
  if (IS_MAC) return path.join(HOME, '.Trash');
  return path.join(process.env.XDG_DATA_HOME || path.join(HOME, '.local', 'share'), 'Trash', 'files');
}

/** The full sidebar payload, assembled in one round trip. */
export async function sidebarModel() {
  const [quick, cloud, vols, net] = await Promise.all([quickAccess(), cloudFolders(), drives(), networkPlaces()]);
  return {
    home: HOME,
    userName: os.userInfo().username,
    quick,
    cloud,
    drives: vols,
    network: net,
    trash: trashPath(),
  };
}
