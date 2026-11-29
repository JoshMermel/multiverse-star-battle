// Hint soundness and memory.  Run:  node --test   (from the repo root)
//
// The replay follows Hint from an empty board on the first puzzle of every
// book, checking each move against the stored solution. It's a sample, not a
// proof: set SLOW_TESTS=1 to also replay the large puzzle that used to run
// out of memory (about a minute).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import v8 from 'node:v8';
import vm from 'node:vm';
import { PuzzleSolver } from '../solver.js';
import { CELL, HINT_COLOR } from '../constants.js';

const DATA = new URL('../data/', import.meta.url);
const manifest = JSON.parse(fs.readFileSync(new URL('manifest.json', DATA), 'utf8'));

// Row `num` (1-based, as the game numbers them) of a book, as the minimal game object the solver accepts.
function gameFrom(book, num = 1) {
  const lines = fs.readFileSync(new URL(`${book}.csv`, DATA), 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  const header = lines[0].split(',');
  const row = Object.fromEntries(lines[num].split(',').map((value, i) => [header[i], value]));
  const n = Number(row.N);
  const regions = header.filter(h => h.startsWith('board')).map(h => row[h]).filter(Boolean);
  const starsPerGroup = Math.round([...row.solution].filter(ch => ch === 'x').length / n);
  return { n, starsPerGroup, regions, state: Array(n * n).fill(CELL.NONE), solution: row.solution };
}

// Padding hints are randomly sampled; make runs repeatable.
function seedRandom() {
  let seed = 12345;
  Math.random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
}

// The moves a hint asks for. Most rules list them in `marks`, a few of the
// simplest in `highlights` (alongside the blue cells, which aren't moves).
function movesIn(hint) {
  return [...(hint.highlights ?? []), ...(hint.marks ?? [])]
    .filter(({ color }) => color === HINT_COLOR.TARGET || color === HINT_COLOR.TARGET_STAR || color === HINT_COLOR.ERROR)
    .map(({ idx, color }) => ({ idx, move: color === HINT_COLOR.TARGET_STAR ? CELL.STAR : color === HINT_COLOR.TARGET ? CELL.DOT : null }));
}

// Applies hints one after another until the puzzle is solved or `maxPresses` is reached.
function followHints(game, { maxPresses = Infinity, label } = {}) {
  seedRandom();
  const solver = new PuzzleSolver(game);
  const solved = () => game.state.every((v, i) => (game.solution[i] === 'x') === (v === CELL.STAR));
  for (let press = 1; press <= maxPresses && !solved(); press++) {
    const hint = solver.getHint();
    assert.ok(hint, `${label}: no hint at press ${press}`);
    let changed = 0;
    for (const { idx, move } of movesIn(hint)) {
      assert.ok(move, `${label}: press ${press} (${hint.ruleKey}) reports an error on a correct board`);
      assert.equal(game.solution[idx] === 'x', move === CELL.STAR,
        `${label}: press ${press} (${hint.ruleKey}) contradicts the solution at cell ${idx}`);
      if (game.state[idx] !== move) { game.state[idx] = move; changed++; }
    }
    assert.ok(changed > 0, `${label}: press ${press} (${hint.ruleKey}) changed nothing`);
  }
  return { solver, solved: solved() };
}

// Books whose first puzzle takes too long for a routine test run.
const TOO_SLOW = new Set([]);

test('following Hint solves the first puzzle of every book without a wrong move', async (t) => {
  for (const { id } of manifest.categories) {
    if (TOO_SLOW.has(id) || !fs.existsSync(new URL(`${id}.csv`, DATA))) continue;
    await t.test(id, () => {
      assert.ok(followHints(gameFrom(id), { label: id }).solved, `${id}: not solved`);
    });
  }
});

test('the unit completion cache keeps one entry per unit and level, however far the solve goes', () => {
  const { solver, solved } = followHints(gameFrom('14x14_3star_expert', 3), { label: '14x14_3star_expert #3' });
  assert.ok(solved);
  const levels = 3; // weak, intermediate, strong
  assert.ok(solver._unitCompletionsCache.size > 0);
  assert.ok(solver._unitCompletionsCache.size <= solver.units.length * levels,
    `${solver._unitCompletionsCache.size} entries for ${solver.units.length} units`);
});

test('the completion cache stays under its combo limit, evicting the least recently used', () => {
  const solver = new PuzzleSolver(gameFrom('8x8_beginner'));
  const [a, b, c] = solver.units;
  const first = solver._unitCompletionsByLevel(a, 'weak');
  // Room for two lists of this size.
  Object.defineProperty(solver, 'completionCacheMaxCombos', { value: 2 * first[0].length });
  const second = solver._unitCompletionsByLevel(b, 'weak');
  solver._unitCompletionsByLevel(a, 'weak'); // now b is the older of the two
  solver._unitCompletionsByLevel(c, 'weak');
  assert.ok(solver._cachedCombos <= solver.completionCacheMaxCombos);
  assert.equal(solver._unitCompletionsByLevel(a, 'weak'), first, 'recently used: kept');
  const again = solver._unitCompletionsByLevel(b, 'weak');
  assert.notEqual(again, second, 'evicted');
  assert.deepEqual(again, second, 'and recomputed the same');
});

test('hints are the same however little the cache may hold', () => {
  const run = (limit) => {
    const game = gameFrom('14x14_3star_expert', 3);
    seedRandom();
    const solver = new PuzzleSolver(game);
    if (limit !== undefined) Object.defineProperty(solver, 'completionCacheMaxCombos', { value: limit });
    const hints = [];
    for (let press = 0; press < 40; press++) {
      const hint = solver.getHint();
      hints.push([hint.ruleKey, movesIn(hint)]);
      for (const { idx, move } of movesIn(hint)) game.state[idx] = move;
    }
    return hints;
  };
  assert.deepEqual(run(0), run());
});

test('a cached completion list is recomputed once the board it depends on changes', () => {
  const game = gameFrom('8x8_beginner');
  const solver = new PuzzleSolver(game);
  const row = solver.units[0];
  const before = solver._unitCompletionsByLevel(row, 'weak');
  assert.equal(solver._unitCompletionsByLevel(row, 'weak'), before, 'same board: same object');
  game.state[row.indices[0]] = CELL.DOT;
  const after = solver._unitCompletionsByLevel(row, 'weak');
  assert.equal(after[0].length, before[0].length - 1);
  game.state[row.indices[0]] = CELL.NONE; // as after an undo
  assert.deepEqual(solver._unitCompletionsByLevel(row, 'weak'), before);
});

test('25x25_mono #2010: 40 hints keep under 350 MB of live heap', { skip: !process.env.SLOW_TESTS }, () => {
  // Collect before each sample, so garbage awaiting collection isn't counted.
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc');
  const game = gameFrom('25x25_mono', 2010);
  seedRandom();
  const solver = new PuzzleSolver(game);
  let peak = 0;
  for (let press = 1; press <= 40; press++) {
    for (const { idx, move } of movesIn(solver.getHint())) game.state[idx] = move;
    if (press % 5 === 0) {
      gc();
      peak = Math.max(peak, process.memoryUsage().heapUsed);
    }
  }
  assert.ok(peak < 350e6, `peak live heap ${(peak / 1e6).toFixed(0)} MB`);
});
