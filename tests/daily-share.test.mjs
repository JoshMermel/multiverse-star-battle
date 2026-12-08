// Daily completion share snippet formatting and gating.  Run:  node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyRules, formatDailyShareSnippet } from '../rules.js';

test('formatDailyShareSnippet formats weekday and Sunday daily solve times', () => {
  const weekday = formatDailyShareSnippet('2026-12-07', [
    { label: 'Beginner', seconds: 48 },
    { label: 'Medium', seconds: 112 },
    { label: 'Hard', seconds: 194 },
  ]);
  assert.equal(
    weekday,
    [
      'Multiverse Star Battle Daily — 2026-12-07',
      '⭐ Beginner: 0:48',
      '⭐ Medium: 1:52',
      '⭐ Hard: 3:14',
      'https://joshmermelstein.com/multiverse-star-battle/?book=daily',
    ].join('\n'),
  );

  const sunday = formatDailyShareSnippet('2026-12-06', [
    { label: 'Beginner', seconds: 0 },
    { label: 'Medium', seconds: null },
    { label: 'Hard', seconds: 65 },
    { label: 'Expert', seconds: 365 },
  ]);
  assert.equal(
    sunday,
    [
      'Multiverse Star Battle Daily — 2026-12-06',
      '⭐ Beginner: solved',
      '⭐ Medium: solved',
      '⭐ Hard: 1:05',
      '⭐ Expert: 6:05',
      'https://joshmermelstein.com/multiverse-star-battle/?book=daily',
    ].join('\n'),
  );
});

test('_buildDailyShareSnippet returns null until all of today’s daily puzzles are solved', async () => {
  class FakeGame {}
  applyRules(FakeGame);
  const solved = new Set(['id-b', 'id-m']);
  const times = { 'id-b': 30, 'id-m': 95, 'id-h': 210 };
  const game = new FakeGame();
  game.currentCategoryId = 'daily';
  game.loadedPuzzles = [
    { dailyLabel: 'Beginner', _cachedId: 'id-b' },
    { dailyLabel: 'Medium', _cachedId: 'id-m' },
    { dailyLabel: 'Hard', _cachedId: 'id-h' },
  ];
  game._ensureBrowseIds = async () => {};
  game._getBostonDateStr = () => '2026-12-07';
  game._deps = {
    storageManager: {
      getSolvedList: () => [...solved],
      getSolveTime: (id) => times[id] ?? null,
    },
  };

  assert.equal(await game._buildDailyShareSnippet(), null);

  solved.add('id-h');
  const snippet = await game._buildDailyShareSnippet();
  assert.match(snippet, /Beginner: 0:30/);
  assert.match(snippet, /Medium: 1:35/);
  assert.match(snippet, /Hard: 3:30/);

  game.currentCategoryId = '8x8_beginner';
  assert.equal(await game._buildDailyShareSnippet(), null);
});
