/**
 * File-operation tests. Run with `npm test` (plain Node, no Electron needed).
 * Every test works inside its own temporary folder and removes it afterwards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import * as ops from '../src/main/ops.js';
import { compareVersions, versionFromTag } from '../src/main/version.js';

async function sandbox(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fe-test-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  return dir;
}
const write = async (file, text = 'x') => {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, text);
};
const exists = (p) => fsp.access(p).then(() => true, () => false);
const list = async (dir) => (await fsp.readdir(dir)).sort();

/* ------------------------------------------------------------- naming */

test('uniquePath uses Explorer collision naming', async (t) => {
  const dir = await sandbox(t);
  assert.equal(await ops.uniquePath(dir, 'report.txt'), path.join(dir, 'report.txt'));
  await write(path.join(dir, 'report.txt'));
  assert.equal(await ops.uniquePath(dir, 'report.txt'), path.join(dir, 'report (2).txt'));
  await write(path.join(dir, 'report (2).txt'));
  assert.equal(await ops.uniquePath(dir, 'report.txt'), path.join(dir, 'report (3).txt'));
});

test('uniquePath puts the suffix after a folder’s whole name', async (t) => {
  const dir = await sandbox(t);
  await fsp.mkdir(path.join(dir, 'v1.2 assets'));
  assert.equal(await ops.uniquePath(dir, 'v1.2 assets', true), path.join(dir, 'v1.2 assets (2)'));
});

test('validateName refuses what Explorer refuses', () => {
  assert.ok(ops.validateName(''));
  assert.ok(ops.validateName('   '));
  assert.ok(ops.validateName('a/b'));
  assert.ok(ops.validateName('what?'));
  assert.ok(ops.validateName('CON'));
  assert.ok(ops.validateName('..'));
  assert.ok(ops.validateName('x'.repeat(256)));
  assert.equal(ops.validateName('Quarterly report (final).docx'), null);
});

/* ------------------------------------------------------ create/rename */

test('createFolder and createFile avoid collisions', async (t) => {
  const dir = await sandbox(t);
  const a = await ops.createFolder(dir, 'New folder');
  const b = await ops.createFolder(dir, 'New folder');
  assert.equal(path.basename(a.path), 'New folder');
  assert.equal(path.basename(b.path), 'New folder (2)');
  const f = await ops.createFile(dir, 'notes.txt', 'hi');
  assert.equal(await fsp.readFile(f.path, 'utf8'), 'hi');
});

test('rename refuses to overwrite and allows a case-only change', async (t) => {
  const dir = await sandbox(t);
  await write(path.join(dir, 'a.txt'));
  await write(path.join(dir, 'b.txt'));
  const clash = await ops.rename(path.join(dir, 'a.txt'), 'b.txt');
  assert.equal(clash.ok, false);
  const cased = await ops.rename(path.join(dir, 'a.txt'), 'A.txt');
  assert.equal(cased.ok, true);
  assert.ok((await list(dir)).includes('A.txt'));
});

/* ----------------------------------------------------------- transfer */

test('copy into the same folder makes a numbered duplicate', async (t) => {
  const dir = await sandbox(t);
  await write(path.join(dir, 'photo.jpg'), 'data');
  const result = await ops.transfer('copy', [path.join(dir, 'photo.jpg')], dir);
  assert.equal(result.ok, true);
  assert.deepEqual(await list(dir), ['photo (2).jpg', 'photo.jpg']);
});

test('moving an item into the folder it is already in changes nothing', async (t) => {
  const dir = await sandbox(t);
  await write(path.join(dir, 'keep.txt'));
  const result = await ops.transfer('move', [path.join(dir, 'keep.txt')], dir);
  assert.equal(result.ok, true);
  assert.equal(result.results[0].unchanged, true);
  assert.deepEqual(await list(dir), ['keep.txt']);
});

test('move relocates a folder tree and reports progress', async (t) => {
  const dir = await sandbox(t);
  await write(path.join(dir, 'src', 'deep', 'file.txt'), 'hello');
  await fsp.mkdir(path.join(dir, 'dest'));
  const ticks = [];
  const result = await ops.transfer('move', [path.join(dir, 'src')], path.join(dir, 'dest'), (p) => ticks.push(p));
  assert.equal(result.ok, true);
  assert.equal(await fsp.readFile(path.join(dir, 'dest', 'src', 'deep', 'file.txt'), 'utf8'), 'hello');
  assert.equal(await exists(path.join(dir, 'src')), false);
  assert.ok(ticks.at(-1).finished);
});

test('a folder cannot be copied into itself', async (t) => {
  const dir = await sandbox(t);
  await write(path.join(dir, 'parent', 'child', 'f.txt'));
  const result = await ops.transfer('copy', [path.join(dir, 'parent')], path.join(dir, 'parent', 'child'));
  assert.equal(result.ok, false);
  assert.match(result.results[0].error, /into itself/);
});

test('special files are skipped instead of hanging the copy', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await sandbox(t);
  execFileSync('mkfifo', [path.join(dir, 'pipe')]);
  await fsp.mkdir(path.join(dir, 'dest'));
  const result = await ops.transfer('copy', [path.join(dir, 'pipe')], path.join(dir, 'dest'));
  assert.equal(result.ok, false);
  assert.match(result.results[0].error, /special file/);
});

test('cancelling a copy removes the partial destination', async (t) => {
  const dir = await sandbox(t);
  await write(path.join(dir, 'big.bin'), Buffer.alloc(4 * 1024 * 1024));
  await fsp.mkdir(path.join(dir, 'dest'));
  const signal = { cancelled: true, abortController: new AbortController() };
  const result = await ops.transfer('copy', [path.join(dir, 'big.bin')], path.join(dir, 'dest'), null, signal);
  assert.equal(result.cancelled, true);
  assert.deepEqual(await list(path.join(dir, 'dest')), []);
});

/* ------------------------------------------------------ zip / extract */

test('compress names a folder archive after the whole folder name', async (t) => {
  const dir = await sandbox(t);
  await write(path.join(dir, 'v2.1 release', 'a.txt'));
  const result = await ops.compress([path.join(dir, 'v2.1 release')], dir);
  assert.equal(result.ok, true, result.error);
  assert.equal(path.basename(result.path), 'v2.1 release.zip');
});

test('compress handles a selection spread across folders', async (t) => {
  const dir = await sandbox(t);
  await write(path.join(dir, 'one', 'a.txt'), 'A');
  await write(path.join(dir, 'two', 'b.txt'), 'B');
  const result = await ops.compress([path.join(dir, 'one', 'a.txt'), path.join(dir, 'two', 'b.txt')], dir);
  assert.equal(result.ok, true, result.error);
  const listing = execFileSync('unzip', ['-Z1', result.path], { encoding: 'utf8' }).trim().split('\n').sort();
  assert.deepEqual(listing, ['a.txt', 'b.txt']);
});

test('extract round-trips a compressed folder without nesting it twice', async (t) => {
  const dir = await sandbox(t);
  await write(path.join(dir, 'Project', 'docs', 'readme.md'), '# hi');
  const zipped = await ops.compress([path.join(dir, 'Project')], dir);
  await fsp.rm(path.join(dir, 'Project'), { recursive: true });

  const result = await ops.extract(zipped.path);
  assert.equal(result.ok, true, result.error);
  assert.equal(path.basename(result.path), 'Project');
  assert.equal(await fsp.readFile(path.join(result.path, 'docs', 'readme.md'), 'utf8'), '# hi');

  const again = await ops.extract(zipped.path);
  assert.equal(path.basename(again.path), 'Project (2)');
});

test('extract refuses a file that is not a zip and cleans up a bad one', async (t) => {
  const dir = await sandbox(t);
  await write(path.join(dir, 'notes.txt'));
  assert.equal((await ops.extract(path.join(dir, 'notes.txt'))).ok, false);
  await write(path.join(dir, 'broken.zip'), 'not really a zip');
  const result = await ops.extract(path.join(dir, 'broken.zip'));
  assert.equal(result.ok, false);
  assert.equal(await exists(path.join(dir, 'broken')), false);
});

/* ------------------------------------------------------------ version */

test('compareVersions orders releases numerically', () => {
  assert.ok(compareVersions('1.0.10', '1.0.9') > 0);
  assert.ok(compareVersions('1.1.0', '1.0.99') > 0);
  assert.equal(compareVersions('v1.0.1', '1.0.1'), 0);
  assert.ok(compareVersions('1.0.1-beta', '1.0.1') < 0);
  assert.ok(compareVersions('2.0.0', '10.0.0') < 0);
});

test('versionFromTag reads this project’s tag format', () => {
  assert.equal(versionFromTag('y2027.4-SV-v1.0.2'), '1.0.2');
  assert.equal(versionFromTag('v3.4.5'), '3.4.5');
  assert.equal(versionFromTag('1.2.3'), '1.2.3');
});
