// Tests for hint display titles and How-to-Solve guide anchors (solver-hint-meta.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PuzzleSolver } from '../solver.js';
import { CELL } from '../constants.js';
import { HINT_META_SINGLE, HINT_META_MULTI, getHintMeta, slugifyHeading } from '../solver-hint-meta.js';

const REPO = new URL('../', import.meta.url);

function gameFrom(book, rowIdx = 0) {
  const lines = fs.readFileSync(new URL(`data/${book}.csv`, REPO), 'utf8').trim().split('\n');
  const hdr = lines[0].split(',');
  const c = lines[1 + rowIdx].split(',');
  const row = Object.fromEntries(hdr.map((h, i) => [h, c[i]]));
  const n = Number(row.N);
  const regions = hdr.filter(h => h.startsWith('board_')).map(h => row[h]);
  const stars = [...row.solution.slice(0, n)].filter(ch => ch === 'x').length;
  return { n, starsPerGroup: stars, regions, state: Array(n * n).fill(CELL.NONE), solution: row.solution };
}

function headingIdsFor(mdFilename) {
  const md = fs.readFileSync(new URL(mdFilename, REPO), 'utf8');
  const ids = new Set();
  const counts = new Map();
  for (const line of md.split('\n')) {
    const htmlHeading = line.match(/^<h[234]\s+[^>]*id="([^"]+)"/);
    if (htmlHeading) {
      ids.add(htmlHeading[1]);
      continue;
    }
    const mdHeading = line.match(/^#{2,4}\s+(.+)$/);
    if (!mdHeading) continue;
    const base = slugifyHeading(mdHeading[1].replace(/[*`]/g, ''));
    if (!base) continue;
    const count = counts.get(base) || 0;
    counts.set(base, count + 1);
    ids.add(count === 0 ? base : `${base}-${count}`);
  }
  return ids;
}

test('every ruleKey in 1★ and 2★+ rule lists has exact metadata coverage', () => {
  const s1 = new PuzzleSolver(gameFrom('8x8_beginner'));
  const s2 = new PuzzleSolver(gameFrom('9x9_beginner'));
  const keys1 = s1._getSingleStarRuleList().map(r => r.key);
  const keys2 = s2._getMultiStarRuleList().map(r => r.key);

  assert.deepEqual(
    keys1.filter(k => !(k in HINT_META_SINGLE)),
    [],
    'every 1★ ruleKey must exist in HINT_META_SINGLE',
  );
  assert.deepEqual(
    Object.keys(HINT_META_SINGLE).filter(k => !keys1.includes(k)),
    [],
    'HINT_META_SINGLE should not contain stale keys',
  );
  assert.deepEqual(
    keys2.filter(k => !(k in HINT_META_MULTI)),
    [],
    'every 2★+ ruleKey must exist in HINT_META_MULTI',
  );
  assert.deepEqual(
    Object.keys(HINT_META_MULTI).filter(k => !keys2.includes(k)),
    [],
    'HINT_META_MULTI should not contain stale keys',
  );
});

test('every declared guide anchor resolves to a real heading in its markdown doc', () => {
  const headingsByDoc = new Map();
  for (const [family, table] of [['1★', HINT_META_SINGLE], ['2★+', HINT_META_MULTI]]) {
    for (const [key, meta] of Object.entries(table)) {
      if (meta.title === null) {
        assert.equal(meta.doc, null, `${family} ${key}: null title must have null doc`);
        assert.equal(meta.anchor, null, `${family} ${key}: null title must have null anchor`);
        continue;
      }
      assert.ok(meta.title.length > 0, `${family} ${key}: title must be non-empty`);
      assert.ok(meta.doc && meta.anchor, `${family} ${key}: titled rule should specify doc and anchor`);
      if (!headingsByDoc.has(meta.doc)) headingsByDoc.set(meta.doc, headingIdsFor(meta.doc));
      assert.ok(
        headingsByDoc.get(meta.doc).has(meta.anchor),
        `${family} ${key}: anchor #${meta.anchor} not found in ${meta.doc}`,
      );
    }
  }
});

test('getHint stamps title and guide link on full hints, while getNudge keeps nudges spoiler-free', () => {
  for (const [book, expectedDoc] of [['8x8_beginner', 'how_to_solve.md'], ['9x9_beginner', 'how_to_solve2.md']]) {
    const solver = new PuzzleSolver(gameFrom(book));
    const hint = solver.getHint();
    assert.ok(hint, `${book}: expected a hint`);
    const meta = getHintMeta(hint.ruleKey, solver.starsPerGroup);
    assert.equal(hint.title, meta.title);
    assert.equal(hint.guideDoc, expectedDoc);
    assert.equal(hint.guideAnchor, meta.anchor);

    const nudge = solver.getNudge(hint);
    assert.ok(nudge, `${book}: expected a nudge`);
    assert.equal(nudge.title, undefined, 'nudge must not reveal technique name');
    assert.equal(nudge.guideDoc, undefined, 'nudge must not carry a guide link');
    assert.equal(nudge.guideAnchor, undefined, 'nudge must not carry a guide anchor');
  }
});
