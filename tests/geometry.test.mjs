import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mirrorMaps } from '../geometry.js';

test('mirrorMaps sends cells to their mirror images on a 4x4 board', () => {
  const { rot180, mainDiag, antiDiag } = mirrorMaps(4);
  // Row 0, column 1 (index 1).
  assert.equal(rot180(1), 14);      // row 3, column 2
  assert.equal(mainDiag(1), 4);     // row 1, column 0
  assert.equal(antiDiag(1), 11);    // row 2, column 3
  // Corners and the diagonals they sit on.
  assert.equal(mainDiag(5), 5);     // on the main diagonal
  assert.equal(antiDiag(6), 6);     // on the anti-diagonal
  assert.equal(rot180(0), 15);
});

test('every mirror map is an involution that stays on the board', () => {
  for (const n of [1, 2, 5, 8, 13]) {
    for (const [name, map] of Object.entries(mirrorMaps(n))) {
      for (let i = 0; i < n * n; i++) {
        const j = map(i);
        assert.ok(Number.isInteger(j) && j >= 0 && j < n * n, `${name}(${i}) for n=${n}`);
        assert.equal(map(j), i, `${name} twice for n=${n}, cell ${i}`);
      }
    }
  }
});
