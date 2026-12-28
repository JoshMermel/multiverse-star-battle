// Daily slot persistence and midnight rollover behavior.  Run:  node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyPuzzleLoader } from '../puzzle-loader.js';

function withFakeLocalStorage(fn) {
  const store = new Map();
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: {
      get length() { return store.size; },
      key: (i) => [...store.keys()][i] ?? null,
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    },
  });
  return Promise.resolve().then(() => fn(store)).finally(() => {
    if (prevDesc) Object.defineProperty(globalThis, 'localStorage', prevDesc);
    else delete globalThis.localStorage;
  });
}

function makeGame(dateStr, solvedIds = []) {
  class FakeGame {}
  applyPuzzleLoader(FakeGame);
  const game = new FakeGame();
  game.puzzleCache = new Map();
  game._loadToken = 0;
  game._getBostonDateStr = () => dateStr;
  game.isSunday = () => false;
  game._deps = {
    storageManager: {
      getSolvedList: () => [...solvedIds],
    },
  };
  game.computePuzzleId = async (puz) => puz._id;
  game._setPuzzleCounter = (num) => { game.currentPuzzleNum = num; };
  game.loadPuzzle = async (puz, catId) => {
    game.loaded = { puz, catId };
  };
  return game;
}

test('daily slot memory persists on the same day and resets after midnight rollover', async () => {
  await withFakeLocalStorage((store) => {
    const day1 = makeGame('2026-12-27');
    assert.equal(day1._getRememberedPuzzleNum('daily'), null);

    day1._rememberDailySlot(3);
    assert.equal(day1._getRememberedPuzzleNum('daily'), 3);

    // Next morning: yesterday's Hard slot no longer applies.
    const day2 = makeGame('2026-12-28');
    assert.equal(day2._getRememberedPuzzleNum('daily'), null);

    // Corrupt storage falls back cleanly to null.
    store.set('sb_daily_slot', '{not valid json');
    assert.equal(day2._getRememberedPuzzleNum('daily'), null);
  });
});

test('loadDailyCategory defaults to today’s first unsolved tier when no slot is specified', async () => {
  await withFakeLocalStorage(async () => {
    const dailyPuzzles = [
      { dailyLabel: 'Beginner', _id: 'p-b' },
      { dailyLabel: 'Medium', _id: 'p-m' },
      { dailyLabel: 'Hard', _id: 'p-h' },
    ];

    // None solved yet -> Beginner (slot 1).
    const g1 = makeGame('2026-12-28', []);
    g1._cacheBook('daily_2026-12-28', dailyPuzzles);
    await g1.loadDailyCategory(null);
    assert.equal(g1.currentPuzzleNum, 1);
    assert.equal(g1.loaded.puz.dailyLabel, 'Beginner');

    // Beginner already solved -> Medium (slot 2).
    const g2 = makeGame('2026-12-28', ['p-b']);
    g2._cacheBook('daily_2026-12-28', dailyPuzzles);
    await g2.loadDailyCategory(null);
    assert.equal(g2.currentPuzzleNum, 2);
    assert.equal(g2.loaded.puz.dailyLabel, 'Medium');

    // All solved -> falls back cleanly to Beginner (slot 1).
    const g3 = makeGame('2026-12-28', ['p-b', 'p-m', 'p-h']);
    g3._cacheBook('daily_2026-12-28', dailyPuzzles);
    await g3.loadDailyCategory(null);
    assert.equal(g3.currentPuzzleNum, 1);

    // Explicit slot (e.g. ?book=daily&puzzle=hard deep link) is still honored.
    const g4 = makeGame('2026-12-28', []);
    g4._cacheBook('daily_2026-12-28', dailyPuzzles);
    await g4.loadDailyCategory(3);
    assert.equal(g4.currentPuzzleNum, 3);
    assert.equal(g4.loaded.puz.dailyLabel, 'Hard');
  });
});
