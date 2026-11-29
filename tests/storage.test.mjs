// Saving: broken browser storage, and cloud sync against a stand-in Firebase.  Run:  node --test   (from the repo root)
import { test } from 'node:test';
import assert from 'node:assert/strict';

// localStorage whose reads or writes can be made to throw.
const disk = new Map();
const broken = { read: false, write: false };
const guard = (kind) => { if (broken[kind]) throw new Error(`storage ${kind} refused`); };
globalThis.localStorage = {
  getItem(k) { guard('read'); return disk.get(k) ?? null; },
  setItem(k, v) { guard('write'); disk.set(k, String(v)); },
  removeItem(k) { guard('write'); disk.delete(k); },
  key(i) { guard('read'); return [...disk.keys()][i]; },
  get length() { guard('read'); return disk.size; },
};

// One user document. `undefined` means it doesn't exist.
const cloud = { doc: undefined, writes: 0 };
const db = {
  collection: () => ({
    doc: () => ({
      get: async () => ({ exists: cloud.doc !== undefined, data: () => structuredClone(cloud.doc) }),
      set: async ({ solved }) => {
        cloud.writes++;
        cloud.doc = { solved: solved.union ? [...new Set([...(cloud.doc?.solved ?? []), ...solved.union])] : solved };
      },
    }),
  }),
};
globalThis.firebase = {
  initializeApp() {},
  firestore: Object.assign(() => db, { FieldValue: { arrayUnion: (...union) => ({ union }) } }),
  auth: () => ({ onAuthStateChanged() {}, getRedirectResult: async () => {} }),
};
console.warn = () => {};

const { safeStorage } = await import('../safe-storage.js');
const { applyHistory } = await import('../history.js');
const { applyRules } = await import('../rules.js');
const { CELL } = await import('../constants.js');
const sharedModule = await import('../storage.js');

let instance = 0;
// A StorageManager built from whatever is on "disk" now, as after a page load.
async function freshManager({ stored = {}, doc, user = null } = {}) {
  broken.read = broken.write = false;
  for (const key of safeStorage.keys()) safeStorage.removeItem(key);
  disk.clear();
  for (const [k, v] of Object.entries(stored)) disk.set(k, v);
  cloud.doc = doc;
  cloud.writes = 0;
  const { storageManager } = await import(`../storage.js?instance=${++instance}`);
  storageManager.user = user;
  return storageManager;
}
const USER = { uid: 'u1' };
const onDisk = (key) => JSON.parse(disk.get(key));

test('solves made while signed out are uploaded on the next sync', async () => {
  const m = await freshManager({ stored: { sb_solved: '["a","b"]' }, doc: { solved: ['a'] }, user: USER });
  await m._syncFromCloud();
  assert.deepEqual(cloud.doc.solved, ['a', 'b']);
});

test('sync merges both directions', async () => {
  const m = await freshManager({ stored: { sb_solved: '["a","b"]' }, doc: { solved: ['c'] }, user: USER });
  await m._syncFromCloud();
  assert.deepEqual([...cloud.doc.solved].sort(), ['a', 'b', 'c']);
  assert.deepEqual(onDisk('sb_solved').sort(), ['a', 'b', 'c']);
});

test('nothing is written when the cloud already has everything', async () => {
  const m = await freshManager({ stored: { sb_solved: '["a"]' }, doc: { solved: ['a', 'b'] }, user: USER });
  await m._syncFromCloud();
  assert.equal(cloud.writes, 0);
  assert.deepEqual(onDisk('sb_solved'), ['a', 'b']);
});

test('a missing cloud document is created from local solves', async () => {
  const m = await freshManager({ stored: { sb_solved: '["a"]' }, user: USER });
  await m._syncFromCloud();
  assert.deepEqual(cloud.doc.solved, ['a']);
});

test('corrupt or mistyped saved values load as empty, and a copy is kept', async () => {
  for (const junk of ['not json', 'null', '{}', '"a"']) {
    const m = await freshManager({ stored: { sb_solved: junk } });
    assert.deepEqual(m.getSolvedList(), [], junk);
    assert.equal(disk.get('sb_solved_corrupt'), junk);
    m.markPuzzleSolved('x');
    assert.deepEqual(onDisk('sb_solved'), ['x']);
    await m.clearAllPuzzleData();
    assert.deepEqual([...disk.keys()], []);
  }
  const m = await freshManager({ stored: { sb_solve_times: '[1]', sb_elapsed_times: 'null' } });
  m.saveSolveTime('x', 5);
  m.saveElapsedTime('y', 7);
  assert.deepEqual([m.getSolveTime('x'), m.getElapsedTime('y')], [5, 7]);
});

test('obsolete saves are cleaned up and current ones kept', async () => {
  await freshManager({ stored: { sb_state_old: 'x', sb_v2_state_new: 'S' } });
  assert.deepEqual([...disk.keys()], ['sb_v2_state_new']);
});

test('when writes fail, progress is still saved for the rest of the visit', async () => {
  const m = await freshManager({ stored: { sb_v2_state_p: '--' } });
  broken.write = true;
  m.savePuzzleState('p', ['star', 'dot']);
  m.saveAutoDots('p', ['star', 'dot'], [1]);
  m.saveHighlights('p', [1, null]);
  m.saveElapsedTime('p', 9);
  m.markPuzzleSolved('p');
  assert.deepEqual(m.getPuzzleState('p'), ['star', 'dot'], 'not the stale value on disk');
  assert.deepEqual(m.getAutoDots('p', ['star', 'dot']), [1]);
  assert.deepEqual(m.getHighlights('p', 2), [1, null]);
  assert.deepEqual([m.getElapsedTime('p'), m.getSolvedList()], [9, ['p']]);
  await m.clearAllPuzzleData();
  assert.equal(m.getPuzzleState('p'), null);
});

test('completely blocked storage does not stop the app loading or saving', async () => {
  broken.read = broken.write = true;
  const { storageManager: m } = await import(`../storage.js?instance=${++instance}`);
  m.savePuzzleState('p', ['star']);
  assert.deepEqual(m.getPuzzleState('p'), ['star']);
  assert.equal(m.getPuzzleState('other'), null);
  await m.clearAllPuzzleData();
  assert.equal(m.getPuzzleState('p'), null);
});

// --- Reacting to a cloud sync (history.js) ---

function gameShowing(state, { id = 'p' } = {}) {
  class Game {}
  applyHistory(Game);
  applyRules(Game);
  const game = Object.assign(new Game(), {
    n: 2, state, regions: ['AABB'], starsPerGroup: 1, solution: 'x...', currentPuzzleUniqueId: id,
    history: ['earlier', 'now'], historyIdx: 1,
    updateVisuals() {}, updateControls() {}, validate() {}, updateSolvedUI() { this.badgeUpdates = (this.badgeUpdates ?? 0) + 1; },
  });
  return game;
}
// history.js uses the un-suffixed storage module.
const shared = sharedModule.storageManager;

test('a sync that changes nothing on screen keeps undo history', async () => {
  await freshManager();
  const game = gameShowing([CELL.DOT, CELL.NONE, CELL.NONE, CELL.NONE]);
  shared.savePuzzleState('p', game.state);
  game.refreshAfterCloudSync();
  assert.deepEqual([game.history.length, game.historyIdx, game.badgeUpdates], [2, 1, 1]);
});

test('a sync reloads a board that was solved elsewhere, or saved differently', async () => {
  await freshManager();
  const solvedElsewhere = gameShowing(new Array(4).fill(CELL.NONE), { id: 'q' });
  shared._solvedCache = ['q'];
  solvedElsewhere.refreshAfterCloudSync();
  assert.equal(solvedElsewhere.state[0], CELL.STAR);

  const stale = gameShowing(new Array(4).fill(CELL.NONE));
  shared.savePuzzleState('p', [CELL.DOT, CELL.NONE, CELL.NONE, CELL.NONE]);
  stale.refreshAfterCloudSync();
  assert.deepEqual([stale.state[0], stale.history.length], [CELL.DOT, 1]);
});

test('a sync that arrives before the first puzzle has loaded does nothing', () => {
  class Game {}
  applyHistory(Game);
  assert.doesNotThrow(() => new Game().refreshAfterCloudSync());
});
