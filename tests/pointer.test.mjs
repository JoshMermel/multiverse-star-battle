// Which finger owns a stroke on the board.  Run:  node --test   (from the repo root)
import { test } from 'node:test';
import assert from 'node:assert/strict';

const element = () => ({ dataset: {}, style: {}, children: [], appendChild(c) { this.children.push(c); }, addEventListener() {} });
globalThis.document = { createElement: element };
globalThis.window = { matchMedia: () => ({ matches: false }) };

const { applyRenderer } = await import('../renderer.js');

// A 3x3 board whose stroke handling records what the real game would.
function board() {
  class Game {
    n = 3;
    isDragging = false;
    draggedIndices = [];
    _registerCell() {}
    handleStart(idx) { this.isDragging = true; this.draggedIndices = [idx]; }
    handleDrag(idx) { this.draggedIndices.push(idx); }
  }
  applyRenderer(Game);
  const game = new Game();
  const grid = game._buildGrid(new Set());
  const fire = (type, pointerId, idx, isPrimary) => {
    const cell = { dataset: { index: String(idx) }, setPointerCapture() {} };
    grid[type]({ pointerId, isPrimary, button: 0, preventDefault() {}, target: { closest: () => cell } });
  };
  return { game, fire };
}

test('a second finger takes over from a finger resting on one cell', () => {
  const { game, fire } = board();
  fire('onpointerdown', 1, 0, true);
  fire('onpointerdown', 2, 4, false);
  assert.equal(game.activePointerId, 2);
  assert.deepEqual(game.draggedIndices, [4]);
});

test('a second finger leaves a longer stroke alone', () => {
  const { game, fire } = board();
  fire('onpointerdown', 1, 0, true);
  fire('onpointerover', 1, 1, true);
  fire('onpointerdown', 2, 8, false);
  fire('onpointerover', 2, 7, false);
  fire('onpointerover', 1, 2, true);
  assert.equal(game.activePointerId, 1);
  assert.deepEqual(game.draggedIndices, [0, 1, 2]);
});

test('a primary pointer replaces a stroke whose lift was never delivered', () => {
  const { game, fire } = board();
  fire('onpointerdown', 1, 0, true);
  fire('onpointerover', 1, 1, true);
  fire('onpointerdown', 9, 5, true);
  assert.equal(game.activePointerId, 9);
  assert.deepEqual(game.draggedIndices, [5]);
});

test('middle and side mouse buttons do not start a stroke', () => {
  class Game {
    n = 3;
    isDragging = false;
    draggedIndices = [];
    _registerCell() {}
    handleStart(idx) { this.isDragging = true; this.draggedIndices = [idx]; }
    handleDrag(idx) { this.draggedIndices.push(idx); }
  }
  applyRenderer(Game);
  const game = new Game();
  const grid = game._buildGrid(new Set());
  const cell = { dataset: { index: '0' }, setPointerCapture() {} };
  for (const button of [1, 3, 4]) {
    grid.onpointerdown({ pointerId: 1, isPrimary: true, button, preventDefault() {}, target: { closest: () => cell } });
  }
  assert.equal(game.isDragging, false);
  assert.deepEqual(game.draggedIndices, []);
});
