/**
 * Development backend.
 *
 * The renderer talks to the main process only through `window.explorer`. When
 * that bridge is absent — i.e. the page was opened in a plain browser rather
 * than Electron — this module installs an in-memory filesystem behind the same
 * API, so the whole UI can be built and reviewed without launching the app.
 *
 * It is loaded lazily and only when the real bridge is missing, so it costs
 * nothing in production.
 */

const now = Date.now();
const day = 86400000;

/** A synthetic tree that exercises every icon family and view mode. */
const TREE = {
  '/': ['Users', 'Applications', 'System', 'Volumes'],
  '/Users': ['matthew'],
  '/Users/matthew': ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Movies', 'Projects', '.zshrc'],
  '/Users/matthew/Desktop': ['Screenshot 2026-08-30.png', 'notes.txt', 'Archive'],
  '/Users/matthew/Desktop/Archive': ['old-notes.md'],
  '/Users/matthew/Documents': [
    'Coto Ecosystem.docx', 'price_comparison.xlsx', 'Understanding loops.docx',
    'Book.xlsx', 'Coto Dual License.pdf', 'Budget 2026.xlsx', 'Reports',
  ],
  '/Users/matthew/Documents/Reports': ['Q1.pdf', 'Q2.pdf', 'Q3.pdf', 'summary.csv'],
  '/Users/matthew/Downloads': [
    'WindowsIcons-main.zip', 'installer.dmg', 'photo.jpg', 'video.mp4',
    'data.json', 'archive.tar.gz', 'font.ttf', 'presentation.pptx',
  ],
  '/Users/matthew/Pictures': ['sunset.jpg', 'wallpaper.png', 'diagram.svg', 'Camera Roll'],
  '/Users/matthew/Pictures/Camera Roll': ['IMG_0001.heic', 'IMG_0002.heic'],
  '/Users/matthew/Music': ['track1.mp3', 'track2.flac', 'playlist.m3u'],
  '/Users/matthew/Movies': ['holiday.mov', 'render.mp4'],
  '/Users/matthew/Projects': ['file-explorer', 'website', 'scripts'],
  '/Users/matthew/Projects/file-explorer': [
    'package.json', 'README.md', 'index.js', 'styles.css', 'app.ts', 'main.py',
    'Dockerfile', '.gitignore', 'src', 'node_modules',
  ],
  '/Users/matthew/Projects/file-explorer/src': ['app.js', 'util.js', 'view.tsx'],
  '/Users/matthew/Projects/file-explorer/node_modules': ['electron', 'vite'],
  '/Users/matthew/Projects/website': ['index.html', 'style.scss', 'script.js'],
  '/Users/matthew/Projects/scripts': ['deploy.sh', 'backup.ps1', 'clean.bat'],
  '/Applications': ['Safari.app', 'Terminal.app', 'Xcode.app'],
  '/System': ['Library'],
  '/System/Library': [],
  '/Volumes': ['Backup Drive'],
  '/Volumes/Backup Drive': ['archive.zip'],
};

const isDir = (path) => Object.prototype.hasOwnProperty.call(TREE, path);
const join = (dir, name) => (dir === '/' ? `/${name}` : `${dir}/${name}`);

/** Deterministic pseudo-random so sizes and dates are stable across reloads. */
function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function makeEntry(dir, name) {
  const path = join(dir, name);
  const directory = isDir(path);
  const seed = hash(path);
  const dot = name.lastIndexOf('.');
  return {
    name,
    path,
    isDir: directory,
    isLink: false,
    hidden: name.startsWith('.'),
    size: directory ? 0 : (seed % 8_000_000) + 512,
    mtime: now - (seed % 90) * day,
    birthtime: now - (seed % 180) * day,
    atime: now - (seed % 30) * day,
    ext: directory || dot <= 0 ? '' : name.slice(dot + 1).toLowerCase(),
  };
}

const settings = {
  showHidden: false, showExtensions: true, viewMode: 'details',
  sortKey: 'name', sortDir: 'asc', groupBy: 'none', filter: 'all',
  detailsPane: false, previewPane: false, navPaneWidth: 232, detailsPaneWidth: 300,
  compact: false, theme: 'system', glass: true, accent: '#0a5dc2',
  launchTo: 'home', customLaunchPath: '', pinned: [], favorites: [], recents: [],
  columns: { name: 300, dateModified: 170, type: 130, size: 100 },
  navPane: true,   // windowButtons left unset, so it follows env.platform
};

let clipboard = { paths: [], cut: false };

const ok = (extra = {}) => ({ ok: true, ...extra });

/** Install the mock. Returns true when it took effect. */
export function installDevMock() {
  if (window.explorer) return false;

  window.explorer = {
    env: async () => ok({
      platform: 'darwin', tier: 'transparent', macOS: 26, desktop: null,
      home: '/Users/matthew', userName: 'matthew', fullName: 'Matthew',
      hostName: 'dev', sep: '/', dark: matchMedia('(prefers-color-scheme: dark)').matches,
      versions: { electron: 'dev', chrome: 'dev', node: 'dev' },
    }),

    readDir: async (dir) => {
      // Mirror the real Mac: without Full Disk Access, ~/.Trash is EPERM.
      if (dir === '/Users/matthew/.Trash') {
        return { ok: false, path: dir, entries: [], error: 'You don\u2019t currently have permission to access .Trash.', code: 'EPERM' };
      }
      const names = TREE[dir];
      if (!names) return { ok: false, path: dir, entries: [], error: `${dir} isn't accessible.` };
      const entries = names.map((name) => makeEntry(dir, name));
      return ok({ path: dir, entries: settings.showHidden ? entries : entries.filter((e) => !e.hidden) });
    },

    stat: async (path) => {
      const dir = path.slice(0, path.lastIndexOf('/')) || '/';
      const name = path.slice(path.lastIndexOf('/') + 1);
      if (!isDir(path) && !(TREE[dir] || []).includes(name)) {
        return { ok: false, error: `${name} isn't accessible.` };
      }
      return ok({ entry: makeEntry(dir, name) });
    },

    childCount: async (path) => ok({ count: (TREE[path] || []).length }),
    diskSpace: async () => ok({ space: { total: 994_662_584_320, free: 321_446_150_144 } }),
    linkTarget: async () => ok({ target: null }),
    exists: async (path) => ok({ exists: isDir(path) }),

    textPreview: async (path) => ok({
      text: `# ${path.split('/').pop()}\n\nThis is mock content served by the development backend.\nRun the app under Electron to read real files.\n`,
      truncated: false,
      size: 128,
    }),

    folderSize(path, onProgress) {
      // Animate a plausible count-up so the details pane's live total is visible.
      let bytes = 0;
      const target = (hash(path) % 900_000_000) + 4_000_000;
      const timer = setInterval(() => {
        bytes = Math.min(target, bytes + target / 8);
        onProgress?.({ bytes, files: 12, folders: 3, done: bytes >= target });
        if (bytes >= target) clearInterval(timer);
      }, 90);
      return { promise: Promise.resolve(ok({ bytes: target, done: true })), cancel: () => clearInterval(timer) };
    },

    search(root, query, onResults) {
      const needle = query.toLowerCase();
      const hits = [];
      for (const [dir, names] of Object.entries(TREE)) {
        if (!dir.startsWith(root) && root !== '/') continue;
        for (const name of names) {
          if (name.toLowerCase().includes(needle)) hits.push(makeEntry(dir, name));
        }
      }
      let finish;
      const promise = new Promise((resolve) => { finish = resolve; });
      const timer = setTimeout(() => {
        onResults?.(hits);
        finish(ok({ count: hits.length, truncated: false }));
      }, 120);
      return {
        promise,
        cancel() {
          clearTimeout(timer);
          finish(ok({ count: 0, truncated: false, cancelled: true }));
        },
      };
    },

    /* Mutations are no-ops that report success, so the UI paths stay walkable. */
    newFolder: async (parent) => ok({ path: join(parent, 'New folder') }),
    newFile: async (parent, name) => ok({ path: join(parent, name) }),
    rename: async (from, name) => ok({ path: join(from.slice(0, from.lastIndexOf('/')) || '/', name) }),
    trash: async (paths) => ok({ results: paths.map((p) => ({ path: p, ok: true })) }),
    deletePermanently: async (paths) => ok({ results: paths.map((p) => ({ path: p, ok: true })) }),
    compress: async (paths, dest) => ok({ path: join(dest, 'Archive.zip') }),
    createShortcut: async (target, dest) => ok({ path: join(dest, 'Shortcut') }),

    transfer(mode, sources, dest, onProgress) {
      let done = 0;
      let settled = false;
      let finish;
      const total = sources.length * 1_000_000;
      const timer = setInterval(() => {
        done = Math.min(total, done + total / 10);
        onProgress?.({ done, total, count: sources.length, index: 0, name: sources[0] });
      }, 80);
      const complete = setTimeout(() => {
        if (settled) return;
        settled = true;
        clearInterval(timer);
        finish(ok({ results: sources.map((s) => ({ src: s, ok: true, path: join(dest, s.split('/').pop()) })) }));
      }, 900);
      return {
        promise: new Promise((resolve) => { finish = resolve; }),
        cancel: () => {
          if (settled) return;
          settled = true;
          clearInterval(timer);
          clearTimeout(complete);
          finish(ok({ results: [], cancelled: true }));
        },
      };
    },

    sidebar: async () => ok({
      model: {
        home: '/Users/matthew',
        userName: 'matthew',
        quick: [
          { name: 'Desktop', path: '/Users/matthew/Desktop', icon: 'folders/desktop' },
          { name: 'Downloads', path: '/Users/matthew/Downloads', icon: 'folders/downloads' },
          { name: 'Documents', path: '/Users/matthew/Documents', icon: 'folders/documents' },
          { name: 'Pictures', path: '/Users/matthew/Pictures', icon: 'folders/pictures' },
          { name: 'Music', path: '/Users/matthew/Music', icon: 'folders/music' },
          { name: 'Videos', path: '/Users/matthew/Movies', icon: 'folders/videos' },
        ],
        cloud: [
          { name: 'iCloud Drive', path: '/Users/matthew/Documents', provider: 'icloud', account: null, icon: null, fallbackIcon: 'folders/onedrive', kind: 'cloud' },
          { name: 'Google Drive', path: '/Users/matthew/Documents', provider: 'googledrive', account: 'me@gmail.com', icon: null, fallbackIcon: 'folders/onedrive', kind: 'cloud' },
          { name: 'Proton Drive', path: '/Users/matthew/Documents', provider: 'protondrive', account: 'me@proton.me', icon: null, fallbackIcon: 'folders/onedrive', kind: 'cloud' },
        ],
        drives: [
          { name: 'Macintosh HD', path: '/', icon: 'devices/drives/windows', isSystem: true, total: 994_662_584_320, free: 321_446_150_144 },
          { name: 'Backup Drive', path: '/Volumes/Backup Drive', icon: 'devices/drives/drive', total: 2_000_398_934_016, free: 1_204_398_934_016 },
        ],
        network: [],
        trash: '/Users/matthew/.Trash',
      },
    }),

    drives: async () => (await window.explorer.sidebar()).model.drives
      ? ok({ drives: (await window.explorer.sidebar()).model.drives })
      : ok({ drives: [] }),

    open: async () => ok(),
    reveal: async () => ok(),
    thumbnail: async () => ok({ thumb: null }),

    recents: async () => ok({
      entries: [
        '/Users/matthew/Documents/Book.xlsx',
        '/Users/matthew/Documents/price_comparison.xlsx',
        '/Users/matthew/Documents/Understanding loops.docx',
        '/Users/matthew/Documents/Coto Ecosystem.docx',
        '/Users/matthew/Documents/Coto Dual License.pdf',
        '/Users/matthew/Pictures/sunset.jpg',
        '/Users/matthew/Downloads/presentation.pptx',
        '/Users/matthew/Projects/file-explorer/README.md',
      ].map((path) => {
        const dir = path.slice(0, path.lastIndexOf('/'));
        const entry = makeEntry(dir, path.slice(path.lastIndexOf('/') + 1));
        return { ...entry, activity: 'You edited this' };
      }),
    }),

    favorites: async () => ok({ entries: [] }),
    copyText: async () => ok(),
    clipboardWrite: async (paths, cut) => ok({ state: (clipboard = { paths, cut }) }),
    clipboardRead: async () => ok({ state: clipboard }),

    getSettings: async () => ok({ settings }),
    setSettings: async (patch) => ok({ settings: Object.assign(settings, patch) }),
    toggleFavorite: async (path) => {
      const set = new Set(settings.favorites);
      set.has(path) ? set.delete(path) : set.add(path);
      settings.favorites = [...set];
      return ok({ favorites: settings.favorites });
    },
    togglePinned: async (item) => {
      const list = settings.pinned.filter((p) => p.path !== item.path);
      if (list.length === settings.pinned.length) list.push(item);
      settings.pinned = list;
      return ok({ pinned: list });
    },

    watch: async () => ok(),
    unwatch: async () => ok(),
    onWatchChanged: () => () => {},

    window: {
      minimize: async () => ok(),
      toggleMaximize: async () => ok({ maximized: false }),
      toggleFullScreen: async () => ok({ fullScreen: false }),
      close: async () => ok(),
      isMaximized: async () => ok({ maximized: false }),
      newWindow: async () => ok(),
      onState: () => () => {},
      onFocus: () => () => {},
    },

    messageBox: async () => ok({ response: 0 }),
    pickFolder: async () => ({ ok: false }),
    onMenuCommand: () => () => {},
    onThemeChanged: () => () => {},
    pathForFile: () => null,
    openWithList: async () => ok({ apps: [{ name: 'Preview', path: '/Applications/Preview.app' }] }),
    openWith: async () => ok(),
    startDrag: () => {},
  };

  document.documentElement.dataset.devmock = 'true';
  console.info('[explorer] running against the development mock backend');
  return true;
}
