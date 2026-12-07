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
      set: async ({ solved, ...rest }) => {
        cloud.writes++;
        cloud.doc = {
          ...cloud.doc, ...rest,
          solved: solved.union ? [...new Set([...(cloud.doc?.solved ?? []), ...solved.union])] : solved,
        };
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
  // Naming the stored keys too forgets removals that failed in an earlier test.
  for (const key of [...safeStorage.keys(), ...Object.keys(stored)]) safeStorage.removeItem(key);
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
    assert.deepEqual([...disk.keys()], ['sb_data_epoch']);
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

// --- Whose progress is on this browser ---

const A = { uid: 'a' }, B = { uid: 'b' };
const solvedOnDisk = () => onDisk('sb_solved').sort();
// Account A's progress: two solves, a board, colors and a time.
const progressOfA = {
  sb_owner: 'a', sb_cleared_at: '0', sb_solved: '["a1","a2"]', sb_v2_state_a1: 'S.--', sb_hl_a1: '2:01------',
  sb_solve_times: '{"a1":30}', 'setting-dark-mode': 'true',
};
// Signs `user` in on a browser holding A's progress, answering any prompt with `choice`.
async function signInOverA(user, choice, { doc, stored = progressOfA } = {}) {
  const m = await freshManager({ stored, doc, user });
  const seen = { asked: 0, replaced: 0, signedOut: 0 };
  m.signOut = async () => { seen.signedOut++; };
  m.setCallbacks({
    onDataReplaced: () => seen.replaced++,
    onAccountMismatch: async () => { seen.asked++; return choice; },
  });
  await m._connectAccount();
  return { m, seen };
}

test('progress with no owner is adopted by whoever signs in', async () => {
  const { sb_owner, sb_cleared_at, ...unowned } = progressOfA;
  const { seen } = await signInOverA(B, null, { stored: unowned, doc: { solved: ['b1'] } });
  assert.equal(seen.asked, 0);
  assert.equal(disk.get('sb_owner'), 'b');
  assert.deepEqual(solvedOnDisk(), ['a1', 'a2', 'b1']);
  assert.deepEqual(cloud.doc.solved.sort(), ['a1', 'a2', 'b1']);
});

test('the owner signing back in is not asked', async () => {
  const { seen } = await signInOverA(A, null, { doc: { solved: ['a1'] } });
  assert.deepEqual([seen.asked, seen.replaced], [0, 0]);
  assert.deepEqual(cloud.doc.solved.sort(), ['a1', 'a2']);
});

test("another account can set the progress aside, and its owner gets it all back", async () => {
  const { m, seen } = await signInOverA(B, 'switch', { doc: { solved: ['b1'] } });
  assert.deepEqual([seen.asked, seen.replaced], [1, 1]);
  assert.deepEqual(m.getSolvedList(), ['b1']);
  assert.deepEqual(cloud.doc.solved, ['b1'], "none of A's solves reach B");
  assert.equal(m.getPuzzleState('a1'), null);
  assert.equal(m.getHighlights('a1', 4), null);
  assert.equal(m.getSolveTime('a1'), null);
  assert.equal(disk.get('setting-dark-mode'), 'true', 'settings stay put');

  m.savePuzzleState('b1', ['star']);
  m.user = A;
  cloud.doc = { solved: ['a1'] };
  await m._connectAccount();
  assert.deepEqual(m.getSolvedList().sort(), ['a1', 'a2']);
  assert.deepEqual(cloud.doc.solved.sort(), ['a1', 'a2']);
  for (const [key, value] of Object.entries(progressOfA)) assert.equal(disk.get(key), value, key);
  assert.equal(m.getPuzzleState('b1'), null);
  assert.equal(disk.get('sb_aside:b:sb_v2_state_b1'), 'S');
});

test('merging adds the progress to the new account', async () => {
  const { m, seen } = await signInOverA(B, 'merge', { doc: { solved: ['b1'], clearedAt: 5 } });
  assert.equal(seen.asked, 1);
  assert.equal(disk.get('sb_owner'), 'b');
  assert.deepEqual(cloud.doc.solved.sort(), ['a1', 'a2', 'b1'], "an old Clear saves doesn't wipe merged progress");
  assert.deepEqual(m.getPuzzleState('a1'), ['star', 'dot', 'none', 'none']);
});

test('dismissing the prompt signs out and changes nothing', async () => {
  const { seen } = await signInOverA(B, 'cancel', { doc: { solved: ['b1'] } });
  assert.equal(seen.signedOut, 1);
  assert.equal(cloud.writes, 0);
  assert.deepEqual(Object.fromEntries(disk), progressOfA);
});

test('nothing is pushed while the question is unanswered', async () => {
  const m = await freshManager({ stored: progressOfA, doc: { solved: [] }, user: B });
  await m._connectAccount(); // no UI to ask yet
  m.markPuzzleSolved('a3');
  await m._syncToCloud();
  assert.equal(cloud.writes, 0);
  let asked = 0;
  m.signOut = async () => {};
  m.setCallbacks({ onAccountMismatch: async () => { asked++; return 'cancel'; } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(asked, 1);
});

test('an empty browser changes hands without asking', async () => {
  const { seen } = await signInOverA(B, null, {
    stored: { sb_owner: 'a', sb_cleared_at: '9', sb_solved: '[]', sb_v2_state_x: '----' }, doc: { solved: ['b1'] },
  });
  assert.equal(seen.asked, 0);
  assert.deepEqual(solvedOnDisk(), ['b1']);
});

test('a switch that storage refuses puts everything back', async () => {
  const m = await freshManager({ stored: progressOfA, user: B });
  let failed = 0, signedOut = 0;
  m.signOut = async () => { signedOut++; };
  m.setCallbacks({ onAccountMismatch: async () => 'switch', onSwitchFailed: () => failed++ });
  const realSet = localStorage.setItem;
  localStorage.setItem = (k, v) => {
    if (k === 'sb_aside:a:sb_hl_a1') throw new Error('QuotaExceededError');
    realSet(k, v);
  };
  try {
    await m._connectAccount();
  } finally {
    localStorage.setItem = realSet;
  }
  assert.deepEqual([failed, signedOut, cloud.writes], [1, 1, 0]);
  assert.deepEqual(Object.fromEntries(disk), progressOfA);
});

// --- Clear saves across devices ---

test('Clear saves marks the cloud, and the next one is always later', async () => {
  const m = await freshManager({ stored: progressOfA, doc: { solved: ['a1'] }, user: A });
  await m.clearAllPuzzleData();
  const first = cloud.doc.clearedAt;
  assert.deepEqual(cloud.doc.solved, []);
  assert.ok(first > 0);
  assert.equal(disk.get('sb_cleared_at'), String(first));
  disk.set('sb_cleared_at', String(first + 1e9)); // a faster clock cleared last
  await m.clearAllPuzzleData();
  assert.equal(cloud.doc.clearedAt, first + 1e9 + 1);
});

test('a device drops its progress after Clear saves elsewhere, keeping later cloud solves', async () => {
  const { m, seen } = await signInOverA(A, null, { doc: { solved: ['new'], clearedAt: 50 } });
  assert.equal(seen.replaced, 1);
  assert.deepEqual(m.getSolvedList(), ['new']);
  assert.deepEqual(cloud.doc.solved, ['new'], 'the old solves do not come back');
  assert.equal(m.getPuzzleState('a1'), null);
  assert.equal(disk.get('setting-dark-mode'), 'true');
  await m._syncFromCloud();
  assert.equal(seen.replaced, 1, 'only once');
});

test('a device that has never synced is not cleared', async () => {
  const { sb_cleared_at, ...neverSynced } = progressOfA;
  await signInOverA(A, null, { stored: neverSynced, doc: { solved: [], clearedAt: 50 } });
  assert.deepEqual(cloud.doc.solved.sort(), ['a1', 'a2']);
  assert.equal(disk.get('sb_cleared_at'), '50');
});

test('Clear saves while signed out leaves the browser unowned', async () => {
  const m = await freshManager({ stored: progressOfA });
  await m.clearAllPuzzleData();
  assert.equal(disk.get('sb_owner'), undefined);
  assert.equal(cloud.writes, 0);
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

// --- Undo history across puzzle switches ---

test('undo history comes back with its puzzle, if the board still matches', async () => {
  await freshManager();
  const blank = new Array(4).fill(null);
  const snap = (state) => JSON.stringify({ state, dotReasons: {}, highlights: blank });
  const left = ['dot', 'none', 'none', 'none'];
  const game = gameShowing(left);
  const history = [snap(new Array(4).fill('none')), snap(left)];
  Object.assign(game, { history, historyIdx: 1, highlights: blank });
  game._stashHistory();

  const reload = (state) => Object.assign(game, { state, history: [snap(state)], historyIdx: 0, highlights: blank });
  reload(left);
  game._restoreHistory();
  assert.deepEqual([game.history, game.historyIdx], [history, 1]);

  reload(['star', 'none', 'none', 'none']); // changed since, e.g. by another tab
  game._restoreHistory();
  assert.deepEqual([game.history.length, game.historyIdx], [1, 0]);
});

test('only the last few puzzles keep their history', () => {
  const game = gameShowing([]);
  for (let i = 0; i < 25; i++) {
    Object.assign(game, { currentPuzzleUniqueId: `p${i}`, history: ['x', 'y'], historyIdx: 1 });
    game._stashHistory();
  }
  assert.equal(game._histories.size, 10);
  assert.deepEqual([game._histories.has('p14'), game._histories.has('p15'), game._histories.has('p24')], [false, true, true]);
});

test('Clear saves while offline clears the cloud on next sync instead of resurrecting solves', async () => {
  const m = await freshManager({ stored: progressOfA, doc: { solved: ['a1', 'a2'] }, user: A });
  const origSet = db.collection().doc().set;
  // Simulate offline failure during _clearCloud.
  const origClear = m._clearCloud.bind(m);
  m._clearCloud = async () => false;
  const res = await m.clearAllPuzzleData();
  assert.equal(res.cloudCleared, false);
  assert.ok(disk.get('sb_pending_clear'));
  assert.deepEqual(cloud.doc.solved, ['a1', 'a2']);

  // Reconnect: next sync pushes the pending clear rather than pulling old cloud solves back.
  m._clearCloud = origClear;
  await m._syncFromCloud();
  assert.equal(disk.get('sb_pending_clear'), undefined);
  assert.deepEqual(cloud.doc.solved, []);
  assert.deepEqual(m.getSolvedList(), []);
  assert.ok(origSet);
});

test('account restore keeps the faster positive solve time', async () => {
  const m = await freshManager({
    stored: {
      sb_owner: 'a',
      sb_solved: '["a1"]',
      sb_solve_times: '{"a1":45}',
      'sb_aside:b:sb_solved': '["a1"]',
      'sb_aside:b:sb_solve_times': '{"a1":12}',
    },
    doc: { solved: ['a1'] },
    user: B,
  });
  m.setCallbacks({ onAccountMismatch: async () => 'merge' });
  await m._connectAccount();
  assert.equal(m.getSolveTime('a1'), 12);
});


test('Account A offline pending clear does not wipe Account B when Account B merges', async () => {
  const m = await freshManager({
    stored: {
      sb_owner: 'a',
      sb_solved: '["a1"]',
      sb_pending_clear: String(Date.now()),
    },
    doc: { solved: ['b1', 'b2'] },
    user: B,
  });
  m.setCallbacks({ onAccountMismatch: async () => 'merge' });
  await m._connectAccount();
  assert.equal(disk.get('sb_pending_clear'), undefined);
  assert.deepEqual(cloud.doc.solved.slice().sort(), ['a1', 'b1', 'b2']);
  assert.deepEqual(m.getSolvedList().slice().sort(), ['a1', 'b1', 'b2']);
});
