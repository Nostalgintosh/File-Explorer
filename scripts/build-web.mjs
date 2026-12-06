/**
 * Build the web version.
 *
 * The browser and the desktop app run the same renderer — the only difference
 * is which backend `app.js` finds at boot — so this doesn't compile anything.
 * It lays the same files out for a static host and adds the three things a page
 * needs that a packaged app doesn't: a manifest, a service worker, and a
 * Content-Security-Policy that assumes a network is present and refuses to use
 * it.
 *
 * Output layout, which exists so that `../../assets/icons` resolves the same
 * way it does in the repo:
 *
 *   dist-web/
 *     index.html                the app, at the site root
 *     src/renderer/js, src/renderer/styles
 *     assets/icons/             the Windows 11 icon pack
 *     manifest.webmanifest, sw.js, icons/
 *
 * The renderer keeps its `src/renderer/` path so that it sits the same distance
 * from `assets/icons` as it does in the repo — `fileicons.js` resolves the pack
 * against its own module URL, and one relative path has to be right in both.
 *
 * Everything is referenced relatively, so the build works at a domain root or
 * under a project subpath without being told which.
 */
import { cp, mkdir, rm, readFile, writeFile, readdir, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'dist-web');

/**
 * The page's own CSP. It is stricter than the desktop one in the way that
 * matters for a hosted page: `connect-src 'none'` means this app cannot make a
 * network request at all, so files it reads can't leave the machine.
 */
const CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "frame-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const MANIFEST = {
  name: 'File Explorer',
  short_name: 'Explorer',
  description: "Windows 11's File Explorer, for the browser.",
  start_url: './',
  scope: './',
  display: 'standalone',
  orientation: 'any',
  background_color: '#0b2358',
  theme_color: '#0b2358',
  icons: [
    { src: './icons/icon-256.png', sizes: '256x256', type: 'image/png', purpose: 'any' },
    { src: './icons/icon-1024.png', sizes: '1024x1024', type: 'image/png', purpose: 'any' },
  ],
};

/** Registers the service worker. External, because the CSP forbids inline script. */
const PWA_JS = `/**
 * Progressive-enhancement bootstrap for the web build.
 *
 * The service worker only caches the shell — the app's data is the user's own
 * filesystem, which is not ours to cache — so this is about launching offline
 * and installing to the dock, nothing more.
 */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register(new URL('../../../sw.js', import.meta.url), { scope: new URL('../../../', import.meta.url).pathname })
      .catch((err) => console.warn('[explorer] service worker not registered', err));
  });
}
`;

const SW_JS = (version) => `/**
 * Offline shell for the web build.
 *
 * The shell is precached on install so the app opens with no network. Icons —
 * a thousand small PNGs — are cached the first time each is asked for, because
 * precaching 12MB to show one folder would be worse than being offline.
 *
 * Nothing the user's filesystem returns passes through here. The File System
 * Access API doesn't go over the network, so there is nothing for a cache to
 * see, let alone store.
 */
const VERSION = '${version}';
const SHELL = 'explorer-shell-' + VERSION;
const ICONS = 'explorer-icons-' + VERSION;

const PRECACHE = SHELL_FILES;

/*
 * The list-row icons. 2MB across 500 files is too much to hold up the install
 * for, and too useful to leave to chance — a folder of spreadsheets opened
 * offline with no icons looks broken — so they are warmed in the background
 * once the shell is live.
 */
const ICON_WARM = ICON_FILES;
const FALLBACK_ICON = './assets/icons/files/generic.32.png';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

async function warmIcons() {
  const cache = await caches.open(ICONS);
  for (let i = 0; i < ICON_WARM.length; i += 32) {
    // In batches, so this doesn't open 500 connections at once and starve the
    // requests the open window is actually waiting on.
    await cache.addAll(ICON_WARM.slice(i, i + 32)).catch(() => {});
  }
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== ICONS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
      .then(warmIcons)
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // The icon pack never changes within a build, so cache-first is safe and is
  // what keeps a folder of 400 files from issuing 400 requests twice.
  if (url.pathname.includes('/assets/icons/')) {
    event.respondWith(
      caches.open(ICONS).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit) return hit;
        try {
          const response = await fetch(request);
          if (response.ok) cache.put(request, response.clone());
          return response;
        } catch {
          // Offline, and only the 32px tier is warmed. The same icon upscaled is
          // still the right icon; a generic page in place of a folder is not.
          const small = url.pathname.replace(/(\\.32)?\\.png$/, '.32.png');
          return (await cache.match(small)) || (await cache.match(FALLBACK_ICON)) || Response.error();
        }
      })
    );
    return;
  }

  // Shell: network first so a deploy is picked up, cache as the offline answer.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) caches.open(SHELL).then((cache) => cache.put(request, response.clone()));
        return response;
      })
      .catch(async () => (await caches.match(request)) || (await caches.match('./index.html')))
  );
});
`;

async function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(full, base)));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

async function main() {
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });

  /* --- renderer -------------------------------------------------------- */
  await cp(path.join(ROOT, 'src/renderer/js'), path.join(OUT, 'src/renderer/js'), { recursive: true });
  await cp(path.join(ROOT, 'src/renderer/styles'), path.join(OUT, 'src/renderer/styles'), { recursive: true });
  await writeFile(path.join(OUT, 'src/renderer/js/pwa.js'), PWA_JS);

  /* --- icon pack ------------------------------------------------------- */
  await cp(path.join(ROOT, 'assets/icons'), path.join(OUT, 'assets/icons'), { recursive: true });

  /* --- app icons ------------------------------------------------------- */
  await mkdir(path.join(OUT, 'icons'), { recursive: true });
  await cp(path.join(ROOT, 'assets/icons/folders/explorer.png'), path.join(OUT, 'icons/icon-256.png'));
  await cp(path.join(ROOT, 'build/icon.png'), path.join(OUT, 'icons/icon-1024.png'));

  /* --- the page -------------------------------------------------------- */
  let html = await readFile(path.join(ROOT, 'src/renderer/index.html'), 'utf8');
  html = html
    .replace(/<!--\s*\n\s*Locked-down CSP[\s\S]*?-->/, [
      '<!--',
      '    Locked-down CSP. A hosted page reads the filesystem through the File System',
      '    Access API, which is not a network API — so `connect-src \'none\'` costs the app',
      '    nothing and means nothing it reads can be sent anywhere.',
      '  -->',
    ].join('\n'))
    .replace(/<meta http-equiv="Content-Security-Policy"[\s\S]*?\/>/, `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`)
    .replace(/href="styles\//g, 'href="src/renderer/styles/')
    .replace(/src="js\//g, 'src="src/renderer/js/')
    .replace('</head>', [
      '  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />',
      '  <meta name="theme-color" content="#0b2358" />',
      '  <link rel="manifest" href="manifest.webmanifest" />',
      '  <link rel="icon" href="icons/icon-256.png" />',
      '  <link rel="apple-touch-icon" href="icons/icon-256.png" />',
      '</head>',
    ].join('\n'))
    .replace('</body>', '  <script type="module" src="src/renderer/js/pwa.js"></script>\n</body>');
  await writeFile(path.join(OUT, 'index.html'), html);

  /* --- manifest & service worker --------------------------------------- */
  await writeFile(path.join(OUT, 'manifest.webmanifest'), `${JSON.stringify(MANIFEST, null, 2)}\n`);

  // The shell is everything but the icon pack, which is far too big to precache.
  const shell = ['./index.html', './manifest.webmanifest'];
  for (const file of await listFiles(path.join(OUT, 'src/renderer'))) shell.push(`./src/renderer/${file}`);

  const version = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  // The 32px tier only: the 256px one is 10MB and only the open view needs it.
  const icons = (await listFiles(path.join(OUT, 'assets/icons')))
    .filter((file) => file.endsWith('.32.png'))
    .map((file) => `./assets/icons/${file}`);

  await writeFile(
    path.join(OUT, 'sw.js'),
    SW_JS(version)
      .replace('SHELL_FILES', JSON.stringify(shell, null, 2))
      .replace('ICON_FILES', JSON.stringify(icons))
  );

  /* --- report ---------------------------------------------------------- */
  let bytes = 0;
  const all = await listFiles(OUT);
  for (const file of all) bytes += (await stat(path.join(OUT, file))).size;
  console.log(`web build → dist-web  (${all.length} files, ${(bytes / 1024 / 1024).toFixed(1)} MB)`);

  if (process.argv.includes('--serve')) return serve();
  console.log('serve it with any static host, e.g.  npx serve dist-web');
}

/* ---------------------------------------------------------------- serving */

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

/**
 * A static server for the finished build, so `npm run web` shows the real
 * thing — same paths, same service worker, same CSP — rather than the repo
 * layout the renderer dev server serves.
 */
function serve() {
  const PORT = Number(process.env.PORT) || 5179;
  http.createServer(async (req, res) => {
    let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (rel.endsWith('/')) rel += 'index.html';

    const file = path.join(OUT, rel);
    if (!file.startsWith(OUT)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
        // The whole point of the build is that the page never reaches out.
        'Cache-Control': 'no-cache',
      });
      res.end(body);
    } catch {
      res.writeHead(404).end('Not found');
    }
  }).listen(PORT, () => console.log(`web build serving on http://localhost:${PORT}`));
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
