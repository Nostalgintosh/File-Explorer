/**
 * Tiny JSON-file store for settings, pinned items, recents and favorites.
 * Writes are debounced and atomic (temp file + rename) so a crash mid-save
 * can't leave a truncated config behind.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';

const DEFAULTS = {
  showHidden: false,
  showExtensions: true,
  viewMode: 'details',            // details | list | tiles | content | icons-{small,medium,large,xlarge}
  sortKey: 'name',
  sortDir: 'asc',
  groupBy: 'none',
  filter: 'all',
  detailsPane: false,
  previewPane: false,
  navPaneWidth: 232,
  detailsPaneWidth: 300,
  compact: false,
  theme: 'system',                // system | light | dark
  glass: true,                    // Liquid Glass effects on/off
  glassLevel: 'balanced',          // subtle | balanced | vivid
  // Traffic lights on the left on macOS, Windows buttons on the right elsewhere.
  windowButtons: process.platform === 'darwin' ? 'mac' : 'windows',
  globalHotkey: '',                // system-wide shortcut; empty = disabled
  accent: '#0a5dc2',
  welcomed: false,                 // first-launch welcome shown
  launchTo: 'home',               // home | thispc | custom
  customLaunchPath: '',
  pinned: [],                     // [{name, path, icon}]
  favorites: [],                  // [path]
  recents: [],                    // [{path, name, at, action}]
  columns: { name: 300, dateModified: 170, type: 130, size: 100 },
  window: { width: 1280, height: 820, x: null, y: null, maximized: false },
};

let cache = null;
let file = null;
let timer = null;

function configPath() {
  file ||= path.join(app.getPath('userData'), 'explorer-settings.json');
  return file;
}

export async function load() {
  if (cache) return cache;
  try {
    const raw = await fsp.readFile(configPath(), 'utf8');
    cache = { ...DEFAULTS, ...JSON.parse(raw) };
    // Merge nested defaults so a config written by an older version stays valid.
    cache.columns = { ...DEFAULTS.columns, ...(cache.columns || {}) };
    cache.window = { ...DEFAULTS.window, ...(cache.window || {}) };
  } catch {
    cache = structuredClone(DEFAULTS);
  }
  return cache;
}

export function get() {
  return cache || structuredClone(DEFAULTS);
}

export function set(patch) {
  cache = { ...get(), ...patch };
  schedule();
  return cache;
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(flush, 400);
}

export async function flush() {
  clearTimeout(timer);
  if (!cache) return;
  const target = configPath();
  const temp = `${target}.tmp`;
  try {
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(temp, JSON.stringify(cache, null, 2));
    await fsp.rename(temp, target);
  } catch {
    /* a failed settings write must never take the app down */
  }
}

const MAX_RECENTS = 60;

/** Record a visit/open so the Home page's Recent list reflects real activity. */
export function pushRecent(entry) {
  const list = get().recents.filter((r) => r.path !== entry.path);
  list.unshift({ ...entry, at: Date.now() });
  set({ recents: list.slice(0, MAX_RECENTS) });
  return list;
}

export function toggleFavorite(target) {
  const favs = new Set(get().favorites);
  favs.has(target) ? favs.delete(target) : favs.add(target);
  set({ favorites: [...favs] });
  return [...favs];
}

export function togglePinned(item) {
  const list = get().pinned.slice();
  const i = list.findIndex((p) => p.path === item.path);
  if (i >= 0) list.splice(i, 1);
  else list.push(item);
  set({ pinned: list });
  return list;
}
