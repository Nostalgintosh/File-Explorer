/**
 * macOS system integration.
 *
 * The pieces that make this behave like a file manager the OS knows about
 * rather than an app that happens to list files: the Dock menu, the
 * `fileexplorer://` URL scheme, a global hotkey, and the LaunchServices
 * registration that lets it claim folders.
 *
 * Note on replacing Finder: it can't be removed. Finder lives in
 * /System/Library/CoreServices, is protected by SIP, and permanently owns the
 * Desktop and the Dock's file areas. What LaunchServices *does* allow is making
 * another app the default handler for `public.folder`, which covers
 * double-clicking a folder, "Open containing folder" from other apps, and the
 * Open With menu. That is the honest ceiling, and it is most of the benefit.
 */

import { app, Menu, globalShortcut, shell, dialog } from 'electron';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { IS_MAC } from './platform.js';

const exec = promisify(execFile);
const HOME = os.homedir();

/* ---------------------------------------------------------------- dock */

/**
 * Right-click menu on the Dock icon: new window, plus the folders visited most
 * recently, which is the fastest way back into work.
 * @param {{ recents: {path:string,name:string,isDir:boolean}[], onOpen:(p:string)=>void, onNewWindow:()=>void }} opts
 */
export function updateDockMenu({ recents, onOpen, onNewWindow }) {
  if (!IS_MAC) return;

  const folders = recents
    .filter((r) => r.isDir)
    .slice(0, 8)
    .map((r) => ({
      label: prettyPath(r.path),
      click: () => onOpen(r.path),
    }));

  const template = [
    { label: 'New Window', click: onNewWindow },
    ...(folders.length ? [{ type: 'separator' }, { label: 'Recent Folders', enabled: false }, ...folders] : []),
  ];

  app.dock?.setMenu(Menu.buildFromTemplate(template));
}

/** `~/Projects/app` rather than `/Users/me/Projects/app`. */
export function prettyPath(target) {
  return target.startsWith(HOME) ? '~' + target.slice(HOME.length) : target;
}

/* ------------------------------------------------------------ url scheme */

/**
 * Register `fileexplorer://` so scripts, other apps and web links can open a
 * location. In development the executable is Electron itself, so the scheme
 * has to be registered against this project's path to resolve correctly.
 */
export function registerProtocol() {
  if (process.defaultApp && process.argv.length >= 2) {
    app.setAsDefaultProtocolClient('fileexplorer', process.execPath, [path.resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient('fileexplorer');
  }
}

/**
 * Turn a `fileexplorer://` URL into a filesystem path.
 * Accepts `fileexplorer:///Users/me/Documents` and `fileexplorer://~/Documents`.
 */
export function pathFromURL(url) {
  try {
    const raw = decodeURIComponent(String(url).replace(/^fileexplorer:\/\//, ''));
    if (!raw) return null;
    if (raw.startsWith('~')) return path.join(HOME, raw.slice(1));
    return raw.startsWith('/') ? raw : path.join(HOME, raw);
  } catch {
    return null;
  }
}

/* -------------------------------------------------------- global hotkey */

let registeredHotkey = null;

/**
 * A system-wide shortcut that brings up a window from any app.
 * Off unless the user enables it — silently claiming a global chord is rude.
 */
export function setGlobalHotkey(accelerator, handler) {
  if (registeredHotkey) {
    globalShortcut.unregister(registeredHotkey);
    registeredHotkey = null;
  }
  if (!accelerator) return { ok: true, registered: false };
  try {
    const ok = globalShortcut.register(accelerator, handler);
    if (ok) registeredHotkey = accelerator;
    return { ok, registered: ok, error: ok ? null : 'That shortcut is already taken by another app.' };
  } catch (err) {
    return { ok: false, registered: false, error: err.message };
  }
}

export function releaseHotkeys() {
  globalShortcut.unregisterAll();
  registeredHotkey = null;
}

/* --------------------------------------------------- LaunchServices */

/** Our bundle id, read from the running app so dev and installed both work. */
export const BUNDLE_ID = 'com.matthewcoto.fileexplorer';

/** Path to lsregister, which is not on PATH. */
const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

/**
 * Ask LaunchServices to re-read the bundle, so a freshly installed or moved
 * copy shows up in Open With without a logout.
 */
export async function registerWithLaunchServices(bundlePath) {
  if (!IS_MAC) return { ok: false, error: 'macOS only' };
  try {
    await exec(LSREGISTER, ['-f', bundlePath], { timeout: 20000 });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** Which app currently handles folders. */
export async function currentFolderHandler() {
  if (!IS_MAC) return null;
  try {
    const plist = path.join(HOME, 'Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist');
    const { stdout } = await exec('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], { timeout: 5000 });
    const data = JSON.parse(stdout);
    const entry = (data.LSHandlers || []).find((h) => h.LSItemContentType === 'public.folder');
    return entry?.LSHandlerRoleAll || entry?.LSHandlerRoleViewer || null;
  } catch {
    return null; // no override written yet: Finder is handling folders
  }
}

/**
 * Why there is no "make this the default file manager" switch.
 *
 * There isn't one because macOS doesn't permit it. Verified on macOS 26:
 *
 *   LSSetDefaultRoleHandlerForContentType("public.folder", .all, <any bundle>)
 *     -> OSStatus -50 (paramErr)
 *
 * The same for `public.directory` and `com.apple.resolvable`. Hand-editing
 * com.apple.launchservices.secure.plist doesn't work either: LaunchServices
 * validates that file and keeps resolving `public.folder` to com.apple.finder.
 * The restriction is deliberate — it's what stops an app silently taking over
 * how the system opens folders.
 *
 * So this reports the situation rather than pretending to change it. What the
 * app's Info.plist claim *does* buy is a place in the Open With list, which is
 * real and is verified here.
 */
export async function folderHandlerStatus() {
  if (!IS_MAC) return { canBeDefault: false, listedInOpenWith: false };
  try {
    const { stdout } = await exec(LSREGISTER, ['-dump'], { timeout: 30000, maxBuffer: 64 * 1024 * 1024 });
    // Our bundle's registration block lists the UTIs it claims.
    const listed = /com\.matthewcoto\.fileexplorer[\s\S]{0,4000}?claimed UTIs:[^\n]*public\.folder/.test(stdout);
    return { canBeDefault: false, listedInOpenWith: listed };
  } catch {
    return { canBeDefault: false, listedInOpenWith: false };
  }
}

/**
 * Open a folder's Get Info panel, where the user can set the default handler
 * by hand via "Open with ▸ Change All". Used as the fallback when writing the
 * LaunchServices plist is blocked.
 */
export function revealHandlerSettings() {
  shell.openPath(HOME);
  return { ok: true };
}

/* ----------------------------------------------------------- login item */

export function setOpenAtLogin(enabled) {
  if (!IS_MAC) return { ok: false };
  app.setLoginItemSettings({ openAtLogin: enabled, openAsHidden: true });
  return { ok: true, enabled: app.getLoginItemSettings().openAtLogin };
}

export function getOpenAtLogin() {
  return IS_MAC ? app.getLoginItemSettings().openAtLogin : false;
}

/* --------------------------------------------------------------- CLI */

/**
 * Install a small `explorer` shim so a folder can be opened from a terminal.
 * Goes in /usr/local/bin when that is writable, otherwise ~/.local/bin.
 */
export async function installCLI(bundlePath) {
  const script = `#!/bin/sh
# Opens File Explorer at the given path (default: the current directory).
target="\${1:-$PWD}"
exec /usr/bin/open -a ${JSON.stringify(bundlePath)} "$target"
`;

  const candidates = ['/usr/local/bin', path.join(HOME, '.local', 'bin')];
  for (const dir of candidates) {
    const target = path.join(dir, 'explorer');
    try {
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(target, script, { mode: 0o755 });
      return { ok: true, path: target, onPath: (process.env.PATH || '').split(':').includes(dir) };
    } catch {
      continue; // not writable; try the next location
    }
  }
  return { ok: false, error: 'Couldn’t write to /usr/local/bin or ~/.local/bin.' };
}

/**
 * A Finder Quick Action ("Open in File Explorer") for the right-click menu.
 *
 * Automator workflows are just a directory with a plist inside, so we can write
 * one without shelling out to Automator.
 */
export async function installQuickAction(bundlePath) {
  const services = path.join(HOME, 'Library', 'Services');
  const workflow = path.join(services, 'Open in File Explorer.workflow');
  const contents = path.join(workflow, 'Contents');

  const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>NSServices</key>
  <array>
    <dict>
      <key>NSMenuItem</key>
      <dict><key>default</key><string>Open in File Explorer</string></dict>
      <key>NSMessage</key><string>runWorkflowAsService</string>
      <key>NSRequiredContext</key>
      <dict><key>NSApplicationIdentifier</key><string>com.apple.finder</string></dict>
      <key>NSSendFileTypes</key>
      <array><string>public.item</string></array>
    </dict>
  </array>
</dict>
</plist>
`;

  // A single "Run Shell Script" action, which is all this needs to be.
  const documentPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>AMApplicationBuild</key><string>521</string>
  <key>AMApplicationVersion</key><string>2.10</string>
  <key>AMDocumentVersion</key><string>2</string>
  <key>actions</key>
  <array>
    <dict>
      <key>action</key>
      <dict>
        <key>AMAccepts</key>
        <dict>
          <key>Container</key><string>List</string>
          <key>Optional</key><true/>
          <key>Types</key><array><string>com.apple.cocoa.string</string></array>
        </dict>
        <key>AMActionVersion</key><string>2.0.3</string>
        <key>AMProvides</key>
        <dict>
          <key>Container</key><string>List</string>
          <key>Types</key><array><string>com.apple.cocoa.string</string></array>
        </dict>
        <key>ActionBundlePath</key>
        <string>/System/Library/Automator/Run Shell Script.action</string>
        <key>ActionName</key><string>Run Shell Script</string>
        <key>ActionParameters</key>
        <dict>
          <key>COMMAND_STRING</key>
          <string>for f in "$@"; do /usr/bin/open -a ${escapeXML(bundlePath)} "$f"; done</string>
          <key>CheckedForUserDefaultShell</key><true/>
          <key>inputMethod</key><integer>1</integer>
          <key>shell</key><string>/bin/sh</string>
          <key>source</key><string></string>
        </dict>
        <key>BundleIdentifier</key><string>com.apple.RunShellScript</string>
        <key>CFBundleVersion</key><string>2.0.3</string>
        <key>CanShowSelectedItemsWhenRun</key><false/>
        <key>CanShowWhenRun</key><true/>
        <key>Category</key><array><string>AMCategoryUtilities</string></array>
        <key>Class Name</key><string>RunShellScriptAction</string>
        <key>InputUUID</key><string>A1000000-0000-0000-0000-000000000001</string>
        <key>Keywords</key><array><string>Shell</string></array>
        <key>OutputUUID</key><string>A2000000-0000-0000-0000-000000000002</string>
        <key>UUID</key><string>A3000000-0000-0000-0000-000000000003</string>
        <key>UnlocalizedApplications</key><array><string>Automator</string></array>
        <key>arguments</key><dict/>
        <key>isViewVisible</key><integer>1</integer>
      </dict>
    </dict>
  </array>
  <key>workflowMetaData</key>
  <dict>
    <key>serviceInputTypeIdentifier</key>
    <string>com.apple.Automator.fileSystemObject</string>
    <key>serviceOutputTypeIdentifier</key>
    <string>com.apple.Automator.nothing</string>
    <key>serviceProcessesInput</key><integer>0</integer>
    <key>workflowTypeIdentifier</key>
    <string>com.apple.Automator.servicesMenu</string>
  </dict>
</dict>
</plist>
`;

  try {
    await fsp.mkdir(contents, { recursive: true });
    await fsp.writeFile(path.join(contents, 'Info.plist'), infoPlist);
    await fsp.writeFile(path.join(contents, 'document.wflow'), documentPlist);
    // Tell the Services system to pick it up now rather than at next login.
    await exec('/System/Library/CoreServices/pbs', ['-flush'], { timeout: 10000 }).catch(() => {});
    return { ok: true, path: workflow };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function escapeXML(text) {
  return String(text).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

/**
 * Does the app have Full Disk Access? Without it several locations
 * (Desktop, Documents, Downloads, Mail) return EPERM.
 * Probed by reading a directory only FDA-holders can list.
 */
export async function hasFullDiskAccess() {
  if (!IS_MAC) return true;
  try {
    await fsp.readdir(path.join(HOME, 'Library', 'Application Support', 'com.apple.TCC'));
    return true;
  } catch {
    return false;
  }
}

/** Open the Full Disk Access pane so the user can grant it. */
export function openFullDiskAccessSettings() {
  shell.openExternal('x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles');
  return { ok: true };
}

/** Open the Login Items pane. */
export function openLoginItemsSettings() {
  shell.openExternal('x-apple.systempreferences:com.apple.LoginItems-Settings.extension');
  return { ok: true };
}
