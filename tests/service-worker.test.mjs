// The offline service worker (sw.js), run against stand-in caches and network.  Run:  node --test   (from the repo root)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const REPO = new URL('../', import.meta.url);
const SOURCE = fs.readFileSync(new URL('sw.js', REPO), 'utf8');
const ROOT = 'https://example.test/app/';
const SDK = 'https://www.gstatic.com/firebasejs/10.8.0/firebase-app-compat.js';
const MARKED = fs.readFileSync(new URL('doc.html', REPO), 'utf8').match(/src="(https:\/\/cdn\.jsdelivr[^"]+)"/)[1];

const response = (body) => ({ ok: true, body, text: async () => body, clone() { return response(body); } });

// A worker whose network serves `network`: absolute URL -> body. Anything else, or everything when `offline` is set, fails.
function startWorker(network = {}) {
  const stores = new Map();
  const listeners = {};
  const worker = { offline: false, network, stores };
  const href = (req) => new URL(typeof req === 'string' ? req : req.url, ROOT).href;
  const fetch = async (req) => {
    const url = href(req);
    if (worker.offline || !(url in network)) throw new TypeError(`network error: ${url}`);
    return response(network[url]);
  };
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      match: async (req) => store.get(href(req)),
      put: async (req, res) => { store.set(href(req), res); },
      add: async (req) => { store.set(href(req), await fetch(req)); },
    };
  };
  const caches = { open, keys: async () => [...stores.keys()], delete: async (name) => stores.delete(name) };
  const self = {
    location: new URL(`${ROOT}sw.js`),
    addEventListener: (name, fn) => { listeners[name] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const context = vm.createContext({ self, caches, fetch, URL, console: { warn() {} } });
  vm.runInContext(`${SOURCE}\n;this.APP_SHELL = APP_SHELL; this.PINNED_LIBRARIES = PINNED_LIBRARIES;`, context);
  worker.shell = [...context.APP_SHELL];
  worker.libraries = [...context.PINNED_LIBRARIES];

  // Sends a "Download for offline" message and resolves with the answer.
  worker.ask = async (offline, paths) => {
    let answer, done;
    listeners.message({
      data: { offline, paths },
      ports: [{ postMessage: (msg) => { answer = msg; } }],
      waitUntil: (p) => { done = p; },
    });
    await done;
    // Through JSON: the worker's arrays belong to its own realm.
    return JSON.parse(JSON.stringify(answer));
  };

  worker.install = async () => {
    let done;
    listeners.install({ waitUntil: (p) => { done = p; } });
    await done;
  };
  // { intercepted: false } means the browser would handle the request itself.
  worker.request = async (path, { mode = 'no-cors' } = {}) => {
    let answer;
    const background = [];
    listeners.fetch({
      request: { url: href(path), method: 'GET', mode },
      respondWith: (p) => { answer = p; },
      waitUntil: (p) => background.push(p),
    });
    if (answer === undefined) return { intercepted: false };
    const res = await answer;
    await Promise.all(background);
    return { intercepted: true, body: res.body };
  };
  return worker;
}

// Every shell file, pinned library, the manifest and the guides, each with its path as its body.
function site() {
  const w = startWorker();
  const files = [...w.shell, ...w.libraries, 'doc.html', 'changelog.md', 'data/manifest.json'];
  return Object.fromEntries(files.map((path) => [new URL(path, ROOT).href, path]));
}

test('every local file the game loads is in APP_SHELL', () => {
  const shell = new Set(startWorker().shell.filter((p) => !p.startsWith('http')).map((p) => p.replace(/^\.\//, '')));
  const html = fs.readFileSync(new URL('index.html', REPO), 'utf8');
  const queue = [...html.matchAll(/<(?:script[^>]*\ssrc|link rel="stylesheet" href)="(?!https?:)([^"]+)"/g)].map((m) => m[1]);
  const seen = new Set();
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!file.endsWith('.js')) continue;
    // Static imports, side-effect imports and dynamic import() alike.
    for (const m of fs.readFileSync(new URL(file, REPO), 'utf8').matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)['"]\.\/([^'"]+)['"]/g)) queue.push(m[1]);
  }
  assert.ok(seen.has('script.js') && seen.has('changelog.js') && seen.has('print-booklet.js'), 'the crawl found the module graph');
  assert.deepEqual([...seen].filter((f) => !shell.has(f)), []);
  assert.deepEqual([...shell].filter((f) => f && !fs.existsSync(new URL(f, REPO))), [], 'APP_SHELL names a missing file');
});

test('after installing, the game and the book list work offline', async () => {
  const sw = startWorker(site());
  await sw.install();
  sw.offline = true;
  const page = await sw.request('?book=8x8_beginner&puzzle=3', { mode: 'navigate' });
  assert.equal(page.body, './index.html');
  assert.equal((await sw.request('changelog.js')).body, './changelog.js');
  assert.equal((await sw.request('data/manifest.json')).body, 'data/manifest.json');
});

test('requests to other origins are left alone, apart from the listed SDK files', async () => {
  const sw = startWorker({ ...site(), 'https://firestore.googleapis.com/v1/users/x': 'cloud' });
  await sw.install();
  for (const url of ['https://firestore.googleapis.com/v1/users/x', 'https://firestore.googleapis.com/data/x',
    'https://identitytoolkit.googleapis.com/', 'https://cdn.jsdelivr.net/npm/marked@99.0.0/marked.min.js']) {
    assert.equal((await sw.request(url)).intercepted, false, url);
  }
  sw.offline = true;
  assert.equal((await sw.request(SDK)).body, SDK);
});

test('doc.html gets the guide viewer rather than the game, online and (once visited) offline', async () => {
  const sw = startWorker({ ...site(), [`${ROOT}doc.html?file=how_to_solve.md`]: 'doc.html' });
  await sw.install();
  assert.equal((await sw.request('doc.html?file=how_to_solve.md', { mode: 'navigate' })).body, 'doc.html');
  sw.offline = true;
  assert.equal((await sw.request('doc.html?file=how_to_solve2.md', { mode: 'navigate' })).body, 'doc.html');
});

test('files outside the shell are fetched fresh, with the last copy as the offline fallback', async () => {
  const sw = startWorker(site());
  await sw.install();
  assert.equal((await sw.request('changelog.md')).body, 'changelog.md');
  sw.network[`${ROOT}changelog.md`] = 'newer';
  assert.equal((await sw.request('changelog.md')).body, 'newer');
  sw.offline = true;
  assert.equal((await sw.request('changelog.md')).body, 'newer');
  await assert.rejects(sw.request('images/never-seen.png'));
});

// --- Download for offline play ---

const BOOKS = ['data/a.csv', 'data/b.csv', ...['beginner', 'medium', 'hard', 'expert'].map((tier) => `data/daily_${tier}.csv`)];
const GUIDE_FILES = ['how_to_solve.md', 'how_to_solve2.md', 'design.md'];

// A site with two books, and guides showing three pictures between them.
function fullSite() {
  const files = site();
  const add = (path, body = path) => { files[new URL(path, ROOT).href] = body; };
  add('data/manifest.json', JSON.stringify({ categories: [{ id: 'daily' }, { id: 'a' }, { id: 'b' }] }));
  for (const guide of GUIDE_FILES) add(guide, '<img src="images/one.png"> ![two](images/two.png "x") ![3](./images/sub/three.png)');
  for (const path of [...BOOKS, 'images/one.png', 'images/two.png', 'images/sub/three.png']) add(path);
  files[MARKED] = 'marked';
  return files;
}

test('the download list covers the shell, guides, pictures and every book', async () => {
  const sw = startWorker(fullSite());
  await sw.install();
  const { result } = await sw.ask('list');
  for (const path of [...sw.shell, MARKED, './doc.html', './changelog.md', './data/manifest.json',
    ...GUIDE_FILES.map((f) => `./${f}`), ...BOOKS.map((f) => `./${f}`), './images/one.png', './images/two.png', './images/sub/three.png']) {
    assert.ok(result.includes(path), path);
  }
  assert.ok(!result.includes('./data/daily.csv'));
  assert.equal(new Set(result).size, result.length);
});

test('after a download, unopened books and guides work offline', async () => {
  const sw = startWorker(fullSite());
  await sw.install();
  const { result: paths } = await sw.ask('list');
  assert.ok((await sw.ask('missing', paths)).result.includes('./data/b.csv'));
  assert.deepEqual((await sw.ask('save', paths)).result, { failed: [], full: false });
  assert.deepEqual((await sw.ask('missing', paths)).result, []);

  sw.offline = true;
  assert.equal((await sw.request('data/b.csv')).body, 'data/b.csv');
  assert.equal((await sw.request('images/sub/three.png')).body, 'images/sub/three.png');
  assert.equal((await sw.request('doc.html?file=how_to_solve2.md', { mode: 'navigate' })).body, 'doc.html');
  assert.equal((await sw.request(MARKED)).body, 'marked');
  // The list, and so the "Ready" check, still works offline.
  assert.deepEqual((await sw.ask('list')).result, paths);
});

test('a file that cannot be fetched is reported, not counted as saved', async () => {
  const network = fullSite();
  delete network[`${ROOT}data/b.csv`];
  const sw = startWorker(network);
  await sw.install();
  const { result: paths } = await sw.ask('list');
  assert.deepEqual((await sw.ask('save', paths)).result.failed, ['./data/b.csv']);
  assert.deepEqual((await sw.ask('missing', paths)).result, ['./data/b.csv']);
});

test('downloading never replaces individual shell files', async () => {
  const sw = startWorker(fullSite());
  await sw.install();
  sw.network[`${ROOT}script.js`] = 'newer';
  await sw.ask('save', ['./script.js']);
  sw.offline = true;
  assert.equal((await sw.request('script.js')).body, './script.js');
});

test('the library doc.html loads is the one the worker saves', async () => {
  assert.ok(SOURCE.includes(`'${MARKED}'`), MARKED);
});

test('a blocked CDN library does not stop the app shell from updating', async () => {
  const network = site();
  const sw = startWorker(network);
  await sw.install();
  // Remove the Firebase CDN files from the network and update a local shell file.
  for (const url of sw.libraries) delete network[url];
  network[`${ROOT}script.js`] = 'updated-script';
  await sw.request('./', { mode: 'navigate' });
  sw.offline = true;
  assert.equal((await sw.request('script.js')).body, 'updated-script');
});
