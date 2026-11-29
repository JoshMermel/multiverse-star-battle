// The inline scripts in index.html: the http -> https redirect and the service worker setup.  Run:  node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const [redirect, workerSetup] = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);

function redirectFor(href, isSecureContext = false) {
  const url = new URL(href);
  let target = null;
  vm.runInNewContext(redirect, {
    window: { isSecureContext },
    location: { href, protocol: url.protocol, hostname: url.hostname, replace: (to) => { target = to; } },
  });
  return target;
}

test('plain http on a public address is sent to https, keeping path and query', () => {
  assert.equal(redirectFor('http://joshmermelstein.com/multiverse-star-battle/?book=daily&puzzle=hard'),
    'https://joshmermelstein.com/multiverse-star-battle/?book=daily&puzzle=hard');
});

test('https, localhost, IP and local-network addresses are left alone', () => {
  assert.equal(redirectFor('https://joshmermelstein.com/', true), null);
  assert.equal(redirectFor('http://localhost:8420/', true), null);
  assert.equal(redirectFor('http://127.0.0.1:8420/', true), null);
  for (const href of ['http://localhost:8420/', 'http://192.168.1.20:8420/', 'http://[::1]:8420/', 'http://laptop.local:8420/',
    'http://app.test/', 'http://nas/']) {
    assert.equal(redirectFor(href), null, href);
  }
});

async function runWorkerSetup({ setting, storageBlocked = false }) {
  const unregistered = [], registered = [], deleted = [];
  const registration = (scope) => ({ scope, unregister: async () => unregistered.push(scope) });
  vm.runInNewContext(workerSetup, {
    URL, URLSearchParams, console,
    location: { href: 'https://example.test/app/?book=x', search: '?book=x' },
    localStorage: {
      getItem: () => { if (storageBlocked) throw new Error('SecurityError'); return setting; },
      setItem() {},
    },
    window: { addEventListener: (name, fn) => fn() },
    navigator: {
      serviceWorker: {
        register: async (url) => registered.push(url),
        getRegistrations: async () => ['https://example.test/app/', 'https://example.test/other/', 'https://example.test/', 'https://example.test/app/sub/']
          .map(registration),
      },
    },
    caches: { keys: async () => ['msb-shell-v3', 'msb-data-v1', 'pp-shell-v2'], delete: async (k) => deleted.push(k) },
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { unregistered, registered, deleted };
}

test("with caching off, only this app's worker and caches are removed", async () => {
  for (const options of [{ setting: null }, { setting: 'false' }, { setting: 'true', storageBlocked: true }]) {
    const { unregistered, registered, deleted } = await runWorkerSetup(options);
    assert.deepEqual(unregistered, ['https://example.test/app/']);
    assert.deepEqual(deleted, ['msb-shell-v3', 'msb-data-v1']);
    assert.deepEqual(registered, []);
  }
});

test('with caching on, the worker is registered and nothing is removed', async () => {
  const { unregistered, registered, deleted } = await runWorkerSetup({ setting: 'true' });
  assert.deepEqual([registered, unregistered, deleted], [['sw.js'], [], []]);
});
