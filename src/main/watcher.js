/**
 * Per-tab directory watching.
 *
 * fs.watch fires a burst of events for a single user action (a save is often
 * rename + change + rename), so changes are coalesced into one "this folder is
 * stale" ping and the renderer re-reads. That is both simpler and more accurate
 * than trying to patch individual rows from event names.
 */
import fs from 'node:fs';

const watchers = new Map(); // key -> { watcher, timer }
const DEBOUNCE = 220;

/**
 * Watch `dir` under `key`, replacing any previous watch for that key.
 * @param {string} key    caller-chosen id (we use the tab id)
 * @param {string} dir
 * @param {() => void} onChange
 */
export function watch(key, dir, onChange) {
  unwatch(key);
  let watcher;
  try {
    watcher = fs.watch(dir, { persistent: false }, () => {
      const rec = watchers.get(key);
      if (!rec) return;
      clearTimeout(rec.timer);
      rec.timer = setTimeout(onChange, DEBOUNCE);
    });
  } catch {
    return false; // unwatchable (gone, or a filesystem without notifications)
  }
  watcher.on('error', () => unwatch(key));
  watchers.set(key, { watcher, timer: null });
  return true;
}

export function unwatch(key) {
  const rec = watchers.get(key);
  if (!rec) return;
  clearTimeout(rec.timer);
  try {
    rec.watcher.close();
  } catch {
    /* already closed */
  }
  watchers.delete(key);
}

export function unwatchAll() {
  for (const key of [...watchers.keys()]) unwatch(key);
}
