// Pure cell-geometry helpers for an n x n board, shared by the game (rules.js)
// and the solver (solver-core.js, solver-rules-*.js). No board/game state --
// every function takes n explicitly and has no side effects.

// 8-way neighbor cell indices (orthogonal + diagonal).
export function getNeighbors8(idx, n) {
  const row = Math.floor(idx / n);
  const col = idx % n;
  const neighbors = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const nr = row + dr, nc = col + dc;
      if (nr >= 0 && nr < n && nc >= 0 && nc < n) {
        neighbors.push(nr * n + nc);
      }
    }
  }
  return neighbors;
}

// Whether two cells are adjacent, including diagonally (the "stars can't
// touch" rule).
export function cellsAdjacent(a, b, n) {
  const ra = Math.floor(a / n), ca = a % n;
  const rb = Math.floor(b / n), cb = b % n;
  return Math.abs(ra - rb) <= 1 && Math.abs(ca - cb) <= 1;
}

// Whether cell a "sees" cell b: same row, same column, or adjacent. Used by
// deductions like "an external cell that sees every candidate in a unit."
// Narrower than same-region visibility, which needs region data callers
// layer on top themselves.
export function cellsSee(a, b, n) {
  const ra = Math.floor(a / n), ca = a % n;
  const rb = Math.floor(b / n), cb = b % n;
  return ra === rb || ca === cb || (Math.abs(ra - rb) <= 1 && Math.abs(ca - cb) <= 1);
}

// The cell-index maps for the symmetries the solver looks for on an n x n
// board: each takes a cell to its mirror image. All three are involutions
// (applying one twice gives the cell back).
export function mirrorMaps(n) {
  return {
    rot180: i => n * n - 1 - i,
    mainDiag: i => (i % n) * n + Math.floor(i / n),
    antiDiag: i => (n - 1 - i % n) * n + (n - 1 - Math.floor(i / n)),
  };
}

// All cell indices in row r / column c of an n x n board.
export function rowIndices(n, r) {
  return Array.from({ length: n }, (_, k) => r * n + k);
}

export function colIndices(n, c) {
  return Array.from({ length: n }, (_, k) => k * n + c);
}

// True when a board's region string carries no real region partition --
// i.e. every non-void cell shares a single region id ("regionless"/
// "shapeless" star battle: just rows, columns, adjacency, and voids, with
// no shape constraint). A real region layout always uses more than one id
// (one per row's worth of stars), so this is a safe, format-free way to
// detect the variant: no separate flag needed anywhere upstream, a board
// string with <= 1 distinct non-void id just IS regionless.
export function isRegionlessBoard(regionString) {
  const ids = new Set(regionString);
  ids.delete('*');
  return ids.size <= 1;
}
