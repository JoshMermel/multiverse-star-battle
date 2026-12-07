import test from 'node:test';
import assert from 'node:assert/strict';

import { computeBrowseJumps } from '../input.js';

const mk = (count, tier = null) => Array.from({ length: count }, () => (tier ? { tier } : {}));

test('computeBrowseJumps hides bar for small books', () => {
  assert.deepEqual(computeBrowseJumps([]), []);
  assert.deepEqual(computeBrowseJumps(mk(8, 'Expert')), []);
  assert.deepEqual(computeBrowseJumps(mk(100, 'Beginner')), []);
  // Even with multiple tiers, <= 60 puzzles needs no jump bar.
  assert.deepEqual(computeBrowseJumps([...mk(30, 'Beginner'), ...mk(30, 'Medium')]), []);
});

test('computeBrowseJumps uses section pills for multi-tier books over 60 puzzles', () => {
  const puzzles = [
    ...mk(100, 'Beginner'),
    ...mk(400, 'Medium'),
    ...mk(400, 'Hard'),
    ...mk(100, 'Expert'),
    ...mk(5, 'Grandmaster'),
    ...mk(5, 'UNSOLVED'),
  ];
  assert.deepEqual(computeBrowseJumps(puzzles), [
    { label: 'Beginner', targetKind: 'section', index: 0 },
    { label: 'Medium', targetKind: 'section', index: 100 },
    { label: 'Hard', targetKind: 'section', index: 500 },
    { label: 'Expert', targetKind: 'section', index: 900 },
    { label: 'Grandmaster', targetKind: 'section', index: 1000 },
    { label: 'UNSOLVED', targetKind: 'section', index: 1005 },
  ]);
});

test('computeBrowseJumps uses 100-step count pills for 101-600 single-tier puzzles', () => {
  assert.deepEqual(computeBrowseJumps(mk(362, 'Grandmaster')), [
    { label: '1–100', targetKind: 'tile', index: 0 },
    { label: '101–200', targetKind: 'tile', index: 100 },
    { label: '201–300', targetKind: 'tile', index: 200 },
    { label: '301–362', targetKind: 'tile', index: 300 },
  ]);
});

test('computeBrowseJumps uses 200-step count pills for >600 single-tier puzzles', () => {
  assert.deepEqual(computeBrowseJumps(mk(1000, 'Beginner')), [
    { label: '1–200', targetKind: 'tile', index: 0 },
    { label: '201–400', targetKind: 'tile', index: 200 },
    { label: '401–600', targetKind: 'tile', index: 400 },
    { label: '601–800', targetKind: 'tile', index: 600 },
    { label: '801–1000', targetKind: 'tile', index: 800 },
  ]);
});
