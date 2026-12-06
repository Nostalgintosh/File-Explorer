#!/usr/bin/env node
/**
 * Build, sign and install File Explorer.app into /Applications.
 *
 * Three things have to happen that `electron-builder` alone doesn't do for a
 * local install:
 *
 *   1. Ad-hoc code signing. Apple Silicon refuses to run an unsigned arm64
 *      binary at all — it isn't a Gatekeeper warning, the process is killed.
 *      `codesign -s -` produces a signature valid on this machine.
 *   2. Clearing the quarantine attribute, which the build tools attach and
 *      which otherwise triggers the "downloaded from the internet" prompt.
 *   3. Registering with LaunchServices, so the bundle appears in Open With
 *      and can be made the default folder handler without a logout.
 *
 * Usage:  npm run install:mac
 */

import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { access, rm, cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const APP_NAME = 'File Explorer.app';
const BUILT = path.join(ROOT, 'dist', 'mac-arm64', APP_NAME);
const INSTALLED = path.join('/Applications', APP_NAME);
const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

const step = (msg) => console.log(`\x1b[36m▸\x1b[0m ${msg}`);
const ok = (msg) => console.log(`  \x1b[32m✓\x1b[0m ${msg}`);
const warn = (msg) => console.log(`  \x1b[33m!\x1b[0m ${msg}`);

const exists = async (p) => {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
};

/** Run a command, streaming its output so a long build doesn't look hung. */
function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: 'inherit', cwd: ROOT, ...opts });
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
    child.on('error', reject);
  });
}

async function main() {
  if (process.platform !== 'darwin') {
    console.error('This installer is macOS-only.');
    process.exit(1);
  }

  /* 1. Build, unless a fresh bundle is already there. */
  if (process.argv.includes('--skip-build') && (await exists(BUILT))) {
    step('Using the existing build');
  } else {
    step('Building File Explorer.app (this takes a minute)');
    await run('npx', ['electron-builder', '--mac', '--arm64']);
  }
  if (!(await exists(BUILT))) {
    console.error(`Build produced nothing at ${BUILT}`);
    process.exit(1);
  }
  ok('Built');

  /* 2. Ad-hoc sign. Required on Apple Silicon — an unsigned arm64 binary is
        killed on launch rather than merely warned about. */
  step('Signing (ad-hoc, valid on this Mac)');
  await exec('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', BUILT], { timeout: 180000 });
  await exec('/usr/bin/codesign', ['--verify', '--deep', BUILT], { timeout: 120000 });
  ok('Signed');

  /* 3. Replace any previous install. */
  if (await exists(INSTALLED)) {
    step('Removing the previous install');
    // Quit it first, or the copy lands on a running bundle.
    await exec('/usr/bin/osascript', ['-e', 'tell application "File Explorer" to quit'], { timeout: 15000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 1200));
    try {
      await rm(INSTALLED, { recursive: true, force: true });
      ok('Removed');
    } catch (err) {
      console.error(`\nCouldn't remove ${INSTALLED}: ${err.message}`);
      console.error('Move it to the Trash yourself, then run this again.');
      process.exit(1);
    }
  }

  /* 4. Install. */
  step('Installing to /Applications');
  try {
    await cp(BUILT, INSTALLED, { recursive: true, verbatimSymlinks: true });
  } catch (err) {
    console.error(`\nCouldn't write to /Applications: ${err.message}`);
    console.error(`Copy it by hand:  cp -R ${JSON.stringify(BUILT)} /Applications/`);
    process.exit(1);
  }
  ok(INSTALLED);

  /* 5. Clear quarantine so it opens without the download prompt. */
  step('Clearing the quarantine flag');
  await exec('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', INSTALLED], { timeout: 60000 }).catch(() => {});
  ok('Cleared');

  /* 6. Tell LaunchServices about it. */
  step('Registering with LaunchServices');
  await exec(LSREGISTER, ['-f', INSTALLED], { timeout: 60000 }).catch(() => {});
  ok('Registered');

  console.log(`
\x1b[32mInstalled.\x1b[0m  File Explorer is now in /Applications.

Next:
  1. Open it from Applications (or Spotlight).
  2. Choose \x1b[1mFile Explorer ▸ Set Up File Explorer…\x1b[0m to make it the
     default folder handler, add the Finder right-click action, and install
     the \`explorer\` terminal command.

\x1b[2mNote: Finder can't be uninstalled — it's a SIP-protected system process and
keeps owning the Desktop and the Dock. Setting the default handler changes
what opens when you double-click a folder, which is as far as macOS allows.\x1b[0m
`);
}

main().catch((err) => {
  console.error(`\nInstall failed: ${err.message}`);
  process.exit(1);
});
