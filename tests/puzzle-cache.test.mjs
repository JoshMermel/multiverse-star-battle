import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyPuzzleLoader } from '../puzzle-loader.js';

function loader() {
  class Game { constructor() { this.puzzleCache = new Map(); } }
  applyPuzzleLoader(Game);
  return new Game();
}

test('the book cache keeps the 8 most recently used books', () => {
  const g = loader();
  for (let i = 1; i <= 8; i++) g._cacheBook(`book${i}`, [i]);
  assert.deepEqual(g._cachedBook('book1'), [1]); // book1 is now the freshest
  g._cacheBook('book9', [9]);                    // pushes out book2, the stalest
  assert.equal(g.puzzleCache.size, 8);
  assert.equal(g._cachedBook('book2'), undefined);
  assert.deepEqual(g._cachedBook('book1'), [1]);
  assert.deepEqual(g._cachedBook('book9'), [9]);
});

test("caching today's daily set drops yesterday's", () => {
  const g = loader();
  g._cacheBook('daily_2026-12-16', ['old']);
  g._cacheBook('book1', [1]);
  g._cacheBook('daily_2026-12-17', ['new']);
  assert.deepEqual([...g.puzzleCache.keys()], ['book1', 'daily_2026-12-17']);
});
