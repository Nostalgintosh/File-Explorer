#!/usr/bin/env node
/**
 * Converts the WindowsIcons `.ico` pack into web-usable PNGs.
 *
 * Every `.ico` holds several frames (256, 64, 48, 40, 32, 24, 20, 16). We emit
 * two PNGs per icon: a 256px one for tiles/large-icon views, and a 32px one that
 * comes from the pack's own hand-tuned 32px frame wherever it exists — a
 * downscaled 256px bitmap looks muddy at list-row sizes, the native frame does not.
 *
 * Output: assets/icons/<category>/<name>.png  +  <name>.32.png
 *         assets/icons/manifest.json
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readdir, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'extracted', 'WindowsIcons-main', 'Icons');
const OUT = path.join(ROOT, 'assets', 'icons');

/** Recursively collect every .ico under `dir`, relative to SRC. */
async function collect(dir, base = '') {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await collect(path.join(dir, entry.name), rel)));
    else if (entry.name.toLowerCase().endsWith('.ico')) out.push(rel);
  }
  return out;
}

/** Frame list for an .ico, as [{ index, width }], largest first. */
async function frames(file) {
  const { stdout } = await exec('magick', ['identify', file]);
  return stdout
    .trim()
    .split('\n')
    .map((line, index) => {
      const m = line.match(/\s(\d+)x(\d+)\s/);
      return m ? { index, width: Number(m[1]) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.width - a.width);
}

/** Pick the frame that best serves `target` px: exact match, else the smallest one above it. */
function frameFor(list, target) {
  const exact = list.find((f) => f.width === target);
  if (exact) return exact;
  const above = [...list].reverse().find((f) => f.width >= target);
  return above ?? list[0];
}

async function main() {
  try {
    await stat(SRC);
  } catch {
    console.error(`Icon source not found at ${SRC}`);
    console.error('Run:  unzip -q -o WindowsIcons-main.zip -d extracted');
    process.exit(1);
  }

  const files = await collect(SRC);
  console.log(`Converting ${files.length} icons...`);

  const manifest = {};
  let done = 0;
  let failed = 0;

  // Bounded concurrency: ImageMagick is happy to saturate every core otherwise.
  const queue = [...files];
  const workers = Array.from({ length: 8 }, async () => {
    for (let rel = queue.pop(); rel; rel = queue.pop()) {
      const src = path.join(SRC, rel);
      const noExt = rel.replace(/\.ico$/i, '');
      const category = path.dirname(noExt) === '.' ? 'root' : path.dirname(noExt);
      const dest = path.join(OUT, noExt);

      try {
        await mkdir(path.dirname(dest), { recursive: true });
        const list = await frames(src);
        const big = frameFor(list, 256);
        const small = frameFor(list, 32);

        await exec('magick', [`${src}[${big.index}]`, '-resize', '256x256', `${dest}.png`]);
        await exec('magick', [`${src}[${small.index}]`, '-resize', '32x32', `${dest}.32.png`]);

        (manifest[category] ||= []).push(path.basename(noExt));
      } catch (err) {
        failed++;
        console.warn(`  ! ${rel}: ${err.message.split('\n')[0]}`);
      }
      if (++done % 50 === 0) console.log(`  ${done}/${files.length}`);
    }
  });

  await Promise.all(workers);
  for (const list of Object.values(manifest)) list.sort();
  await writeFile(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2));

  console.log(`Done: ${done - failed} converted, ${failed} failed.`);
  for (const [cat, list] of Object.entries(manifest)) console.log(`  ${cat}: ${list.length}`);
}

main();
