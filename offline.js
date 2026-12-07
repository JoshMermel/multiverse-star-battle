// "Download for offline play" in Settings: has the service worker (sw.js, which
// does the fetching and caching) save every book and guide.

const BATCH_SIZE = 4;
const INTRO = 'Saves every book and guide on this device (about 60 MB), so the whole game works without a connection. Turns on Aggressive caching.';

// Sends one request to the worker and resolves with its answer.
function ask(worker, offline, paths, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const finish = (settle, value) => {
      clearTimeout(timer);
      channel.port1.close();
      settle(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('No answer from the service worker')), timeoutMs);
    channel.port1.onmessage = ({ data }) => {
      if (data.error) finish(reject, new Error(data.error));
      else finish(resolve, data.result);
    };
    worker.postMessage({ offline, paths }, [channel.port2]);
  });
}

// This app's worker, once any newer version of it has taken over.
async function currentWorker() {
  const registration = await navigator.serviceWorker.register('sw.js');
  await registration.update().catch(() => {}); // offline: use what we have
  const incoming = registration.installing ?? registration.waiting;
  if (incoming) {
    await new Promise((resolve) => {
      const check = () => {
        if (incoming.state === 'activated' || incoming.state === 'redundant') resolve();
      };
      incoming.addEventListener('statechange', check);
      check();
    });
  }
  if (!registration.active) throw new Error('The service worker did not start');
  return registration.active;
}

// Saves everything, calling onProgress(done, total) before each batch; it stops
// early if that returns false. Reports what's missing only after checking the
// caches themselves.
export async function downloadForOffline(onProgress) {
  const worker = await currentWorker();
  // Asks the browser not to evict our data when the device runs low on space.
  // Not awaited: some browsers ask the player first.
  navigator.storage?.persist?.().catch(() => {});
  const paths = await ask(worker, 'list');
  let full = false;
  let cancelled = false;
  for (let done = 0; done < paths.length && !full; done += BATCH_SIZE) {
    if (onProgress(done, paths.length) === false) {
      cancelled = true;
      break;
    }
    ({ full } = await ask(worker, 'save', paths.slice(done, done + BATCH_SIZE)));
  }
  if (cancelled) {
    return { total: paths.length, missing: paths.length, full, cancelled: true, kept: false };
  }
  const missing = await ask(worker, 'missing', paths);
  return { total: paths.length, missing: missing.length, full, cancelled: false, kept: await navigator.storage?.persisted?.() };
}

// What's saved already, or null if there's no worker yet.
async function offlineStatus() {
  const registration = await navigator.serviceWorker.getRegistration();
  const ownScope = new URL('./', location.href).href;
  if (registration?.scope !== ownScope || !registration.active) return null;
  const paths = await ask(registration.active, 'list', undefined, 10000);
  const missing = await ask(registration.active, 'missing', paths, 10000);
  return { total: paths.length, missing: missing.length, kept: await navigator.storage?.persisted?.() };
}

const readyText = ({ total, kept }) => `Ready for offline play: all ${total} files are saved.`
  + (kept ? ' The browser has agreed to keep them.' : ' The browser may still delete them if this device runs low on space.');

export function setupOfflineDownload() {
  const row = document.getElementById('offline-row');
  if (!('serviceWorker' in navigator)) {
    row.hidden = true;
    return;
  }
  const button = document.getElementById('offline-btn');
  const status = document.getElementById('offline-status');
  const toggle = document.getElementById('setting-aggressive-caching');
  let busy = false;
  const show = (text, label) => {
    status.textContent = text;
    button.textContent = label;
  };

  // Says "Ready" only when the caches really do hold everything.
  const refresh = async () => {
    if (busy) return;
    show(INTRO, 'Download');
    if (!toggle.checked) return;
    try {
      const state = await offlineStatus();
      if (!busy && toggle.checked && state?.missing === 0) show(readyText(state), 'Update');
    } catch (err) {
      console.warn('Could not check the offline copy:', err);
    }
  };

  button.addEventListener('click', async () => {
    busy = true;
    button.disabled = true;
    if (!toggle.checked) {
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
    }
    show('Starting…', 'Downloading');
    try {
      const result = await downloadForOffline((done, total) => {
        show(`Downloaded ${done} of ${total} files. Keep this page open.`, 'Downloading');
        return toggle.checked; // switching caching off stops the download
      });
      if (!toggle.checked) {
        // An in-flight save batch may have recreated a cache after caching was
        // switched off; sweep again once the loop has settled.
        if (typeof caches !== 'undefined') {
          const keys = await caches.keys().catch(() => []);
          await Promise.all(keys.filter((k) => k.startsWith('msb-')).map((k) => caches.delete(k)));
        }
        show(INTRO, 'Download');
      }
      else if (result.missing === 0) show(readyText(result), 'Update');
      else if (result.full) show('This device ran out of storage space before everything was saved.', 'Retry');
      else show(`${result.missing} of ${result.total} files couldn't be saved. Check your connection and try again.`, 'Retry');
    } catch (err) {
      if (!toggle.checked) {
        if (typeof caches !== 'undefined') {
          const keys = await caches.keys().catch(() => []);
          await Promise.all(keys.filter((k) => k.startsWith('msb-')).map((k) => caches.delete(k)));
        }
        show(INTRO, 'Download');
      } else {
        console.warn('Offline download failed:', err);
        show("The download didn't work. Check your connection, reload the page and try again.", 'Retry');
      }
    } finally {
      busy = false;
      button.disabled = false;
    }
  });

  document.getElementById('settings-btn').addEventListener('click', refresh);
  toggle.addEventListener('change', refresh);
  show(INTRO, 'Download');
}
