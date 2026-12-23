// Service worker for offline play.
//
// Three kinds of content, three different update strategies (anything on
// another origin that isn't listed in APP_SHELL, or GUIDE_LIBRARY, is left
// alone entirely):
//
//  - App shell (HTML/CSS/JS + Firebase SDK): served instantly from cache.
//    Whenever the app is opened with a connection, the ENTIRE shell is
//    re-fetched fresh in the background as one batch, and only written
//    into the cache if every single file in the batch succeeds. This is
//    deliberately NOT per-file stale-while-revalidate: these files call
//    into each other, so refreshing them independently could leave a
//    mismatched mix of old and new files cached (e.g. a new script.js
//    expecting a method an old cached history.js doesn't have yet). Doing
//    the whole batch together means you either get the fully-new set or
//    you keep the fully-old set — never a partial mix. No manual version
//    bump needed for routine deploys; SHELL_CACHE_NAME only needs bumping
//    for a rare hard reset (e.g. restructuring which files exist).
//
//  - Puzzle data (data/manifest.json, data/*.csv): each file is
//    independent (one book's CSV doesn't call into another's), so plain
//    per-file stale-while-revalidate is safe here — serve cached
//    immediately, refresh that one file in the background.
//
//  - Everything else of ours (the How to Solve pages and their images,
//    changelog.md): network first, so it is never stale, falling back to the
//    last copy seen when offline.
//
// Books and guides are cached as they're opened. "Download for offline play"
// (offline.js) saves the rest, through the messages handled at the bottom.
const SHELL_CACHE_NAME = 'msb-shell-v3';
const DATA_CACHE_NAME = 'msb-data-v1';

const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './favicon.svg',
  './favicon.ico',
  './apple-touch-icon.png',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './style.css',
  './script.js',
  './renderer.js',
  './input.js',
  './keybindings.js',
  './puzzle-loader.js',
  './rules.js',
  './sound.js',
  './history.js',
  './storage.js',
  './solver.js',
  './solver-core.js',
  './solver-hint-meta.js',
  './solver-rules-common.js',
  './solver-rules-single.js',
  './solver-rules-multi.js',
  './solver-rules-multi-lines.js',
  './solver-rules-multi-sync.js',
  './solver-rules-multi-tiles.js',
  './solver-nudges.js',
  './constants.js',
  './geometry.js',
  './safe-storage.js',
  './changelog.js',
  './offline.js',
  './print.js',
  './print-booklet.js',
  './pdf-writer.js',
];

// Versioned third-party libraries (Firebase SDKs + marked for guides). Pinned
// by exact URL, so served cache-first and saved on install/offline download,
// but kept out of APP_SHELL so a blocked CDN (or transient gstatic outage)
// never aborts updateShellCacheAtomically() for the game's own files.
const GUIDE_LIBRARY = 'https://cdn.jsdelivr.net/npm/marked@15.0.12/marked.min.js';
const PINNED_LIBRARIES = [
  'https://www.gstatic.com/firebasejs/10.8.0/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth-compat.js',
  'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore-compat.js',
  GUIDE_LIBRARY,
];

// The How to Solve pages, and the daily files (which the book list leaves out).
const GUIDES = ['./how_to_solve.md', './how_to_solve2.md', './design.md'];
const DAILY_BOOKS = ['daily_beginner', 'daily_medium', 'daily_hard', 'daily_expert'];

// The directory this worker serves, e.g. .../multiverse-star-battle/
const ROOT = new URL('./', self.location.href);
const SHELL_URLS = new Set(APP_SHELL.map((path) => new URL(path, ROOT).href));
const LIBRARY_URLS = new Set(PINNED_LIBRARIES);

function isDataRequest(url) {
  return url.pathname.includes('/data/');
}

// The game's own page, with any query string (but not doc.html).
function isGamePage(url) {
  return url.pathname === ROOT.pathname || url.pathname === `${ROOT.pathname}index.html`;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE_NAME)
      .then((cache) => Promise.all(
        // Cache each file independently so one bad/renamed URL doesn't
        // block the whole app shell from precaching on first install.
        [...APP_SHELL, ...PINNED_LIBRARIES].map((url) =>
          cache.add(url).catch((err) => console.warn('[sw] precache failed:', url, err))
        )
      ))
      // The page that registers us has already fetched the book list without
      // us, so cache it now rather than on the next visit.
      .then(() => caches.open(DATA_CACHE_NAME))
      .then((cache) => cache.add('./data/manifest.json').catch((err) => console.warn('[sw] precache failed: manifest', err)))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        // Only clean up old *shell* caches. Data caches are left alone on
        // purpose, so an app-code update never wipes out puzzle books
        // you've already cached for offline play.
        keys
          .filter((k) => k.startsWith('msb-shell-') && k !== SHELL_CACHE_NAME)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// Refresh the entire app shell together, atomically: fetch every file
// fresh, and only commit any of them to the cache once ALL of them have
// succeeded. If anything fails (offline, one file 404s, etc.), the whole
// refresh is aborted and the existing cached shell is left completely
// untouched — never partially overwritten.
let shellUpdateInFlight = null;
function updateShellCacheAtomically() {
  if (shellUpdateInFlight) return shellUpdateInFlight; // de-dupe concurrent triggers
  shellUpdateInFlight = (async () => {
    try {
      const fetched = await Promise.all(
        APP_SHELL.map((url) =>
          fetch(url, { cache: 'no-store' }).then((res) => {
            if (!res.ok) throw new Error(`Bad response (${res.status}) for ${url}`);
            return [url, res];
          })
        )
      );
      // Every file fetched successfully — now write them all in together.
      const cache = await caches.open(SHELL_CACHE_NAME);
      await Promise.all(fetched.map(([url, res]) => cache.put(url, res)));
    } catch (err) {
      console.warn('[sw] shell refresh skipped (staying on cached version):', err);
    } finally {
      shellUpdateInFlight = null;
    }
  })();
  return shellUpdateInFlight;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  const ours = url.origin === ROOT.origin;

  // Other origins (Firestore, sign-in, ...) must go straight to the network:
  // caching them would serve stale answers forever. The exceptions are the
  // pinned versioned library files (Firebase SDKs and marked).
  const cacheFirst = SHELL_URLS.has(url.href) || LIBRARY_URLS.has(url.href);
  if (!ours && !cacheFirst) return;

  if (ours && isDataRequest(url)) {
    // Per-file stale-while-revalidate: safe here since each data file is
    // independent of the others.
    event.respondWith(
      caches.open(DATA_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);

        const networkFetch = fetch(req)
          .then((res) => {
            if (res && res.ok) {
              event.waitUntil(
                cache.put(req, res.clone()).catch((err) => console.warn('[sw] could not cache data:', req.url, err))
              );
            }
            return res;
          })
          .catch(() => null); // offline — nothing more to do here

        if (cached) {
          event.waitUntil(networkFetch);
          return cached;
        }

        const res = await networkFetch;
        if (res) return res;
        throw new Error('Offline and no cached copy of ' + req.url);
      })
    );
    return;
  }

  // App shell: serve from cache instantly. Once per navigation to the
  // page itself, also kick off the atomic whole-shell background refresh
  // described above, so routine deploys are picked up automatically
  // without ever needing a manual cache-name bump.
  if (ours && isGamePage(url)) {
    event.waitUntil(updateShellCacheAtomically());

    // This is a single-page app: every URL, whatever its query string
    // (?book=..., ?puzzle=...), serves the exact same index.html, with
    // routing handled entirely client-side by script.js reading
    // location.search. So navigation always resolves against the ONE
    // cached document, ignoring the query string entirely -- caching each
    // visited URL as its own separate entry would both (a) grow the shell
    // cache unboundedly as new query-string combinations get visited, and
    // (b) mean a deep link with a never-before-seen query string (e.g. a
    // puzzle shared by a friend, opened for the first time with no
    // connection) fails outright with a bare network error instead of
    // loading the identical cached shell, which would run it just fine.
    event.respondWith(
      fromShellCache(new URL('./index.html', ROOT).href).then((cached) => cached || fetch(req))
    );
    return;
  }

  if (!cacheFirst) {
    event.respondWith(networkFirst(event, url));
    return;
  }

  event.respondWith(
    fromShellCache(req).then((cached) => {
      if (cached) return cached;
      // Not in cache at all (shouldn't normally happen for shell files
      // after install, but cover it) — fetch from network and cache it.
      return fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          event.waitUntil(
            caches.open(SHELL_CACHE_NAME)
              .then((cache) => cache.put(req, copy))
              .catch((err) => console.warn('[sw] could not cache shell file:', req.url, err))
          );
        }
        return res;
      });
    })
  );
});

// Looks only in our own shell cache: caches.match() would search every cache
// on the origin, other apps' included.
function fromShellCache(request) {
  return caches.open(SHELL_CACHE_NAME).then((cache) => cache.match(request));
}

async function networkFirst(event, url) {
  // Keyed without the query string: doc.html?file=... is one page, and the
  // script on it picks the document.
  const key = url.origin + url.pathname;
  const cache = await caches.open(SHELL_CACHE_NAME);
  try {
    const res = await fetch(event.request);
    if (res.ok) {
      event.waitUntil(cache.put(key, res.clone()).catch((err) => console.warn('[sw] could not cache:', key, err)));
    }
    return res;
  } catch (err) {
    const cached = await cache.match(key);
    if (cached) return cached;
    throw err;
  }
}

// --- Download for offline play ---
//
// offline.js asks a few files at a time, so that no one message runs long
// enough for the browser to stop the worker.

function cacheFor(url) {
  return caches.open(url.origin === ROOT.origin && isDataRequest(url) ? DATA_CACHE_NAME : SHELL_CACHE_NAME);
}

async function cachedCopy(path) {
  const url = new URL(path, ROOT);
  return (await cacheFor(url)).match(url.href);
}

// A file's current text, or the saved copy's when offline.
async function latestText(path) {
  try {
    const res = await fetch(new URL(path, ROOT).href, { cache: 'no-cache' });
    if (res.ok) return await res.text();
  } catch {
    // Offline: fall through to the saved copy.
  }
  const cached = await cachedCopy(path);
  if (!cached) throw new Error(`Couldn't read ${path}`);
  return cached.text();
}

// Every file needed to use the whole game offline.
async function offlineFiles() {
  const manifest = JSON.parse(await latestText('./data/manifest.json'));
  // 'daily' is a menu entry rather than a file of its own.
  const books = manifest.categories.map((c) => c.id).filter((id) => id !== 'daily').concat(DAILY_BOOKS);
  const pictures = new Set();
  for (const guide of GUIDES) {
    const text = await latestText(guide);
    for (const [, path] of text.matchAll(/(?:\]\(|src=")(?:\.\/)?(images\/[^)"\s]+)/g)) pictures.add(`./${path}`);
  }
  return [
    ...APP_SHELL, ...PINNED_LIBRARIES, './doc.html', './changelog.md', ...GUIDES, ...pictures,
    './data/manifest.json', ...books.map((id) => `./data/${id}.csv`),
  ];
}

// Returns the paths that couldn't be saved, and whether storage ran out.
async function saveFiles(paths) {
  const failed = [];
  let full = false;
  await Promise.all(paths.map(async (path) => {
    try {
      // Shell files are only filled in if absent (refreshed atomically on
      // navigation), and pinned versioned libraries are immutable once cached.
      if ((APP_SHELL.includes(path) || PINNED_LIBRARIES.includes(path)) && await cachedCopy(path)) return;
      const url = new URL(path, ROOT);
      const res = await fetch(url.href, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`Bad response (${res.status})`);
      await (await cacheFor(url)).put(url.href, res);
    } catch (err) {
      console.warn('[sw] could not save:', path, err);
      failed.push(path);
      full ||= err?.name === 'QuotaExceededError';
    }
  }));
  return { failed, full };
}

async function missingFiles(paths) {
  const found = await Promise.all(paths.map(cachedCopy));
  return paths.filter((_, i) => !found[i]);
}

self.addEventListener('message', (event) => {
  const { offline, paths } = event.data ?? {};
  const port = event.ports?.[0];
  const task = { list: offlineFiles, save: () => saveFiles(paths), missing: () => missingFiles(paths) }[offline];
  if (!task || !port) return;
  event.waitUntil(task().then(
    (result) => port.postMessage({ result }),
    (err) => port.postMessage({ error: String(err?.message ?? err) })
  ));
});
