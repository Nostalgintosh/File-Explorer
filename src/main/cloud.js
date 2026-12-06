/**
 * Cloud storage providers in the navigation pane.
 *
 * Since macOS 12.3 every File Provider service — Google Drive, Proton Drive,
 * OneDrive, Dropbox, Box — mounts under ~/Library/CloudStorage with a directory
 * named `<Provider>-<account>`. iCloud Drive is the exception and still lives in
 * ~/Library/Mobile Documents.
 *
 * Icons come from the provider's own installed application, extracted with
 * `sips` and cached. Two things ruled out the alternatives:
 *
 *   - `app.getFileIcon()` hangs on File Provider paths, which would freeze the
 *     whole app on startup.
 *   - Stripping the macOS rounded-square container to get a bare logo is
 *     unreliable; Proton's icon has gradient noise in the white that turns to
 *     speckle. The unmodified app icon is authentic and recognisable, and it is
 *     also what Windows 11 shows for third-party cloud providers in its own
 *     sidebar.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { IS_MAC, IS_LINUX } from './platform.js';

const exec = promisify(execFile);
const HOME = os.homedir();
const CLOUD_STORAGE = path.join(HOME, 'Library', 'CloudStorage');

/**
 * Known providers.
 *
 * `match` tests the ~/Library/CloudStorage directory name. `apps` are searched
 * in order for an icon. `fallback` is a path into the bundled Windows icon pack
 * for when the desktop client isn't installed.
 */
const PROVIDERS = [
  {
    id: 'icloud',
    name: 'iCloud Drive',
    match: /^iCloud/i,
    // iCloud ships no user-facing app; its File Provider extension holds the icon.
    apps: [
      '/System/Library/PrivateFrameworks/CloudDocs.framework/PlugIns/com.apple.CloudDocs.iCloudDriveFileProvider.appex',
      '/System/Library/PrivateFrameworks/CloudDocs.framework/PlugIns/com.apple.CloudDocs.iCloudDriveFileProviderManaged.appex',
    ],
    linux: [],
    fallback: 'folders/onedrive',
  },
  {
    id: 'googledrive',
    name: 'Google Drive',
    match: /^GoogleDrive[-.]/i,
    apps: ['/Applications/Google Drive.app', '/Applications/Backup and Sync from Google.app'],
    linux: [path.join(HOME, 'Google Drive'), path.join(HOME, 'GoogleDrive')],
    fallback: 'folders/onedrive',
  },
  {
    id: 'protondrive',
    name: 'Proton Drive',
    match: /^ProtonDrive[-.]/i,
    apps: ['/Applications/Proton Drive.app'],
    linux: [path.join(HOME, 'Proton Drive'), path.join(HOME, 'ProtonDrive')],
    fallback: 'folders/onedrive',
  },
  {
    id: 'onedrive',
    name: 'OneDrive',
    match: /^OneDrive/i,
    apps: ['/Applications/OneDrive.app'],
    linux: [path.join(HOME, 'OneDrive')],
    fallback: 'folders/onedrive',
  },
  {
    id: 'dropbox',
    name: 'Dropbox',
    match: /^Dropbox/i,
    apps: ['/Applications/Dropbox.app'],
    linux: [path.join(HOME, 'Dropbox')],
    fallback: 'folders/onedrive',
  },
  {
    id: 'box',
    name: 'Box',
    match: /^Box/i,
    apps: ['/Applications/Box.app', '/Applications/Box Drive.app'],
    linux: [path.join(HOME, 'Box')],
    fallback: 'folders/onedrive',
  },
  {
    id: 'megasync',
    name: 'MEGA',
    match: /^MEGA/i,
    apps: ['/Applications/MEGAsync.app'],
    linux: [path.join(HOME, 'MEGA')],
    fallback: 'folders/onedrive',
  },
  {
    id: 'pcloud',
    name: 'pCloud',
    match: /^pCloud/i,
    apps: ['/Applications/pCloud Drive.app'],
    linux: [path.join(HOME, 'pCloudDrive')],
    fallback: 'folders/onedrive',
  },
  {
    id: 'sync',
    name: 'Sync',
    match: /^Sync[-.]/i,
    apps: ['/Applications/Sync.app'],
    linux: [path.join(HOME, 'Sync')],
    fallback: 'folders/onedrive',
  },
];

const exists = async (p) => {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
};

/**
 * Split `GoogleDrive-me@gmail.com` into a provider and an account.
 * Proton appends a `-folder` suffix that isn't part of the account name.
 */
function parseDirectoryName(dirName) {
  const provider = PROVIDERS.find((p) => p.match.test(dirName));
  if (!provider) {
    // Unknown provider: still show it, using the directory name as the label.
    const [name, ...rest] = dirName.split('-');
    return {
      provider: { id: name.toLowerCase(), name, apps: [], fallback: 'folders/onedrive' },
      account: rest.join('-') || null,
    };
  }
  let account = dirName.slice(dirName.indexOf('-') + 1);
  if (account === dirName) account = null;             // no separator at all
  if (account) account = account.replace(/-folder$/i, '');
  return { provider, account: account || null };
}

/* ------------------------------------------------------------ icon cache */

/** providerId -> file path of the extracted PNG, or null when unavailable. */
const iconCache = new Map();
let cacheDir = null;

export function setIconCacheDir(dir) {
  cacheDir = dir;
}

/**
 * Extract a provider's application icon to a PNG we can show in the sidebar.
 * Returns a path, or null when the app isn't installed.
 *
 * `sips` ships with macOS and is fast (tens of milliseconds); unlike
 * `app.getFileIcon` it never blocks on a File Provider.
 */
async function extractAppIcon(provider) {
  if (iconCache.has(provider.id)) return iconCache.get(provider.id);
  if (!IS_MAC || !cacheDir) {
    iconCache.set(provider.id, null);
    return null;
  }

  const out = path.join(cacheDir, `${provider.id}.png`);
  if (await exists(out)) {
    iconCache.set(provider.id, out);
    return out;
  }

  for (const appPath of provider.apps) {
    if (!(await exists(appPath))) continue;
    try {
      // The icon filename comes from the bundle's own Info.plist, and may or
      // may not already carry the .icns extension.
      const { stdout } = await exec('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIconFile', path.join(appPath, 'Contents', 'Info.plist')], { timeout: 5000 });
      let iconName = stdout.trim();
      if (!iconName) continue;
      if (!iconName.endsWith('.icns')) iconName += '.icns';

      const icns = path.join(appPath, 'Contents', 'Resources', iconName);
      if (!(await exists(icns))) continue;


      await fsp.mkdir(cacheDir, { recursive: true });
      await exec('/usr/bin/sips', ['-s', 'format', 'png', icns, '--out', out, '--resampleHeightWidth', '256', '256'], { timeout: 15000 });

      iconCache.set(provider.id, out);
      return out;
    } catch {
      continue; // try the next candidate application
    }
  }

  iconCache.set(provider.id, null);
  return null;
}

/* --------------------------------------------------------------- discovery */

/**
 * Every cloud location worth showing in the navigation pane.
 * @returns {Promise<{name:string,path:string,provider:string,account:string|null,icon:string|null,fallbackIcon:string,kind:'cloud'}[]>}
 */
export async function cloudFolders() {
  const found = [];

  /* --- iCloud Drive: not a File Provider directory ------------------- */
  const iCloud = path.join(HOME, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
  if (IS_MAC && (await exists(iCloud))) {
    const provider = PROVIDERS.find((p) => p.id === 'icloud');
    found.push({
      name: provider.name,
      path: iCloud,
      provider: provider.id,
      account: null,
      icon: await extractAppIcon(provider),
      fallbackIcon: provider.fallback,
      kind: 'cloud',
    });
  }

  /* --- everything under ~/Library/CloudStorage ------------------------ */
  if (IS_MAC) {
    let entries = [];
    try {
      entries = await fsp.readdir(CLOUD_STORAGE, { withFileTypes: true });
    } catch {
      entries = []; // the directory only exists once a provider is installed
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const { provider, account } = parseDirectoryName(entry.name);
      found.push({
        name: provider.name,
        path: path.join(CLOUD_STORAGE, entry.name),
        provider: provider.id,
        account,
        icon: await extractAppIcon(provider),
        fallbackIcon: provider.fallback,
        kind: 'cloud',
      });
    }
  }

  /* --- Linux: clients sync into plain home directories ---------------- */
  if (IS_LINUX) {
    for (const provider of PROVIDERS) {
      for (const dir of provider.linux || []) {
        if (await exists(dir)) {
          found.push({
            name: provider.name,
            path: dir,
            provider: provider.id,
            account: null,
            icon: null,
            fallbackIcon: provider.fallback,
            kind: 'cloud',
          });
          break; // one entry per provider
        }
      }
    }
  }

  /* --- legacy macOS locations, for older clients ---------------------- */
  if (IS_MAC) {
    for (const provider of PROVIDERS) {
      if (found.some((f) => f.provider === provider.id)) continue;
      for (const dir of provider.linux || []) {
        if (await exists(dir)) {
          found.push({
            name: provider.name,
            path: dir,
            provider: provider.id,
            account: null,
            icon: await extractAppIcon(provider),
            fallbackIcon: provider.fallback,
            kind: 'cloud',
          });
          break;
        }
      }
    }
  }

  // Two accounts with the same provider need the account to tell them apart.
  const counts = new Map();
  for (const f of found) counts.set(f.provider, (counts.get(f.provider) || 0) + 1);
  for (const f of found) {
    if (counts.get(f.provider) > 1 && f.account) f.name = `${f.name} (${f.account})`;
  }

  return found;
}
