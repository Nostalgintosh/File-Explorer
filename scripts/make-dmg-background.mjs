#!/usr/bin/env node
/**
 * Draw the disk image's window background: a drag-to-Applications arrow, and
 * the one step a first-time downloader needs because the app isn't notarised.
 *
 * Writes build/background.png (540×380) and build/background@2x.png, which
 * electron-builder combines into a Retina-ready DMG background.
 * Requires ImageMagick 7 (`magick`).  Usage:  npm run dmg:background
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FONT = '/System/Library/Fonts/SFNS.ttf';

/** Everything is laid out at 1× and multiplied, so both sizes match exactly. */
function draw(scale, out) {
  const s = (n) => Math.round(n * scale);
  const W = s(540);
  const H = s(380);
  // Icons sit at (135, 180) and (405, 180) — see "contents" in package.json.
  const arrowY = s(180);
  const x0 = s(205);
  const x1 = s(335);

  execFileSync('magick', [
    '-size', `${W}x${H}`, 'gradient:#f6f8fc-#e3e9f3',
    // Title.
    '-font', FONT, '-fill', '#1b1b1f', '-pointsize', String(s(19)),
    '-gravity', 'north', '-annotate', `+0+${s(34)}`, 'Drag File Explorer into Applications',
    '-gravity', 'northwest',
    // Arrow: a rounded shaft and a head, in Windows 11's accent blue.
    '-stroke', '#0a5dc2', '-strokewidth', String(s(5)), '-fill', 'none',
    '-draw', `line ${x0},${arrowY} ${x1 - s(10)},${arrowY}`,
    '-stroke', 'none', '-fill', '#0a5dc2',
    '-draw', `polygon ${x1},${arrowY} ${x1 - s(18)},${arrowY - s(12)} ${x1 - s(18)},${arrowY + s(12)}`,
    // First-launch note, on a soft card at the bottom.
    '-fill', '#ffffffcc', '-stroke', '#d3dae6', '-strokewidth', String(Math.max(1, s(1))),
    '-draw', `roundrectangle ${s(28)},${s(282)} ${W - s(28)},${s(356)} ${s(10)},${s(10)}`,
    '-stroke', 'none', '-fill', '#1b1b1f', '-pointsize', String(s(12)),
    '-annotate', `+${s(46)}+${s(294)}`, 'Opening it the first time',
    '-fill', '#5d5d66', '-pointsize', String(s(11)),
    '-annotate', `+${s(46)}+${s(314)}`, 'If macOS says it can’t verify File Explorer, open System Settings ▸',
    '-annotate', `+${s(46)}+${s(331)}`, 'Privacy & Security, scroll down, and click Open Anyway. Only needed once.',
    '-density', String(72 * scale), '-units', 'PixelsPerInch',
    out,
  ]);
}

draw(1, path.join(ROOT, 'build', 'background.png'));
draw(2, path.join(ROOT, 'build', 'background@2x.png'));
console.log('Wrote build/background.png and build/background@2x.png');
