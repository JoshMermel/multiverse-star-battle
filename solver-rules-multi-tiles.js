import { CELL, HINT_COLOR, HINT_SOURCE_VARIANTS, TILE_OUTLINE_COLORS } from './constants.js';

// 2★+ rules built on 2x2 tiles, each of which holds at most one star. Part of
// the 2★+ rule family; see solver-rules-multi.js, which applies this and holds
// the rule list.
export function applyMultiStarTileRules(PuzzleSolver) {
  const p = PuzzleSolver.prototype;

  // -- Tiles (2★+, multi-star-rules-experiment) --------------------------------
  //
  // A "tile" is the set of currently-empty cells within some 2x2-bounded
  // box: two adjacent rows (or columns) times two adjacent columns (or
  // rows). Every pair of cells inside a 2x2 box touches (orthogonally or
  // diagonally), so a tile can NEVER hold more than 1 star, regardless of
  // which of its up to 4 cells are actually still empty.
  //
  // A pair of adjacent rows (or columns) -- a "band" -- still needing K
  // more stars can sometimes have its empties exactly partitioned into K
  // disjoint tiles (a "tiling"). Since each tile holds at most 1 star and
  // there are exactly K of them for K needed stars, pigeonhole forces
  // EVERY tile in that tiling to hold EXACTLY 1 star -- not just "at
  // most". A band can have more than one way to tile its empties into K
  // boxes (an isolated empty column can pair with either neighbor), so
  // multiple tilings -- and hence multiple "confirmed" (exactly-1-star)
  // tiles -- can coexist for the same band.
  //
  // Tilings are board-agnostic (row/column geometry, not regions), so
  // they're computed once per board state and reused by every board and
  // every rule below. More inferences from the same tiles are expected to
  // show up later; add them as their own hintTile* function rather than
  // folding into an existing one, so a hint always traces back to exactly
  // one idea. Python port: tools/scorer/rules_multi_star.py's "Tiles"
  // section (that one doesn't need the topLeftIdx bookkeeping below, since
  // it never renders a hint).

  // All ways to partition columns [offset, hasEmpty.length) into untouched
  // singletons (only where NOT hasEmpty) and adjacent pairs ("boxes", each
  // covering at least one hasEmpty column), such that every hasEmpty
  // position ends up inside exactly one box. Returns a list of tilings,
  // each a list of box start-column ints. A run of hasEmpty columns can
  // tile more than one way (an isolated hasEmpty column can pair with
  // either neighbor), so this can return several tilings for the same
  // hasEmpty pattern -- that's the point.
  p._findTilings = function (hasEmpty, offset = 0) {
    const n = hasEmpty.length;
    if (offset === n) return [[]];
    const results = [];
    if (!hasEmpty[offset]) {
      results.push(...this._findTilings(hasEmpty, offset + 1));
    }
    if (offset + 1 < n && (hasEmpty[offset] || hasEmpty[offset + 1])) {
      for (const rest of this._findTilings(hasEmpty, offset + 2)) {
        results.push([offset, ...rest]);
      }
    }
    return results;
  };

  // Cache key helper for _cachedOnState (solver-core.js) callers that key
  // on a set of cell indices -- order-independent, so the same group of
  // cells always produces the same key regardless of how it was assembled.
  p._groupKey = function (indices) {
    return [...indices].sort((a, b) => a - b).join(',');
  };

  // Every confirmed tiling on the board: a list of { tiles }, where
  // `tiles` is the full set of K disjoint 2x2 tiles from ONE row-band or
  // column-band covering (each { cells: [idx...], topLeftIdx }) -- kept
  // together, not flattened, so a hint about any ONE tile can show the
  // player the WHOLE covering it came from: "these K tiles exactly
  // partition every empty cell of this row/column pair, which needs
  // exactly K more stars, so each tile holds exactly one" is the actual
  // argument: showing just the one relevant tile in isolation doesn't
  // convey why it's trustworthy. The same physical 2x2 square can appear
  // in more than one tiling (a row-band and a column-band view of it, or
  // two different tilings of the same band), so a tile is NOT deduped
  // away here -- see _allConfirmedTilesFlat for the deduped flat view
  // rule 3 needs instead. topLeftIdx is the box's own top-left grid cell
  // (which may not itself be one of `cells`, if that particular corner
  // is already decided) -- used only for positioning the outline overlay.
  // Structural (board-state-independent) geometry for band `u` on `axis`:
  // the two line index-lists and the subset of their union that isn't
  // void. Computed once per (axis, u) per puzzle and cached forever,
  // since it never depends on which cells are filled.
  p._tileBandLines = function (axis, u) {
    if (!this._tileBandLinesCache) this._tileBandLinesCache = new Map();
    const key = axis + ':' + u;
    if (!this._tileBandLinesCache.has(key)) {
      const n = this.n;
      const lineA = [], lineB = [];
      for (let c = 0; c < n; c++) {
        if (axis === 'row') {
          lineA.push(u * n + c);
          lineB.push((u + 1) * n + c);
        } else {
          lineA.push(c * n + u);
          lineB.push(c * n + (u + 1));
        }
      }
      const bandIndices = [...lineA, ...lineB].filter(i => !this.voidIndices?.has(i));
      this._tileBandLinesCache.set(key, { lineA, lineB, bandIndices });
    }
    return this._tileBandLinesCache.get(key);
  };

  // Cached per band rather than on the whole board state: which tilings a
  // given row/column band produces depends only on the state of THAT
  // band's own cells (via starsInBand and hasEmpty below), never on cells
  // elsewhere on the board. Stores only the latest state per band slot so
  // historical states don't accumulate across a solve.
  p._confirmedTiles = function () {
    if (!this._confirmedTilesBandCache) this._confirmedTilesBandCache = new Map();
    const cache = this._confirmedTilesBandCache;
    const n = this.n;
    const quota = this.starsPerGroup;
    const tilings = [];

    for (const axis of ['row', 'col']) {
      for (let u = 0; u < n - 1; u++) {
        const { lineA, lineB, bandIndices } = this._tileBandLines(axis, u);
        const slot = axis + ':' + u;
        const stateKey = bandIndices.map(i => this.vState(i)).join(',');
        let entry = cache.get(slot);
        if (!entry || entry.stateKey !== stateKey) {
          entry = { stateKey, value: this._confirmedTilesBand(axis, u, quota, lineA, lineB) };
          cache.set(slot, entry);
        }
        for (const tiling of entry.value) tilings.push(tiling);
      }
    }
    return tilings;
  };

  // The confirmed tilings for a single row/column band (see
  // _confirmedTiles). tilingId is derived from (axis, u, local index)
  // instead of a global incrementing counter -- every consumer only ever
  // uses it as an opaque Map/Set key to group tiles that came from the
  // SAME tiling (see _colorSlotsForTiles), never its numeric value, and
  // this form stays unique across bands without needing shared mutable
  // state, which a plain per-band counter reset to 0 would not.
  p._confirmedTilesBand = function (axis, u, quota, lineA, lineB) {
    const n = lineA.length;
    const isEmpty = (i) => !this.voidIndices?.has(i) && this.vState(i) === CELL.NONE;

    const starsInBand = [...lineA, ...lineB].filter(i => this.vState(i) === CELL.STAR).length;
    const k = 2 * quota - starsInBand;
    if (k <= 0) return [];

    const hasEmpty = [];
    for (let c = 0; c < n; c++) {
      hasEmpty.push(isEmpty(lineA[c]) || isEmpty(lineB[c]));
    }

    const result = [];
    let localTilingIndex = 0;
    for (const tiling of this._findTilings(hasEmpty)) {
      if (tiling.length !== k) continue;
      // Every tile below shares this same id -- see the color-grouping
      // comment on _colorSlotsForTiles: all tiles from one row-pair/
      // col-pair covering are meant to render as the SAME color, since
      // together they're a single argument ("these K tiles partition
      // this band's empties"), not K separate ones.
      const tilingId = `${axis}:${u}:${localTilingIndex++}`;
      const tiles = [];
      for (const boxStart of tiling) {
        const cells = [lineA[boxStart], lineB[boxStart], lineA[boxStart + 1], lineB[boxStart + 1]]
          .filter(isEmpty);
        if (cells.length === 0) continue;
        const topRow = axis === 'row' ? u : boxStart;
        const leftCol = axis === 'row' ? boxStart : u;
        // axis is carried on both the tiling and each tile (the latter so
        // it survives _allConfirmedTilesFlat's flattening) purely for
        // hint wording -- "row pair" vs "column pair" -- not used in any
        // geometry/matching logic.
        tiles.push({ cells, topLeftIdx: topRow * n + leftCol, tilingId, axis });
      }
      if (tiles.length > 0) result.push({ tiles, axis });
    }
    return result;
  };

  // Flattened, deduped view of every confirmed tile across every tiling
  // (the same physical 2x2 square can be confirmed by more than one
  // tiling) -- what rule 3 needs, since it searches for K disjoint tiles
  // regardless of which tiling(s) originally confirmed each one. Each
  // tile keeps its originating tilingId (see _confirmedTilesImpl), so a
  // hint combining tiles from several tilings can still color-group them
  // by which row-pair/col-pair covering each one came from.
  p._allConfirmedTilesFlat = function () {
    const byKey = new Map();
    for (const { tiles } of this._confirmedTiles()) {
      for (const tile of tiles) {
        const key = this._groupKey(tile.cells);
        if (!byKey.has(key)) byKey.set(key, tile);
      }
    }
    return [...byKey.values()];
  };

  // Assigns one color-slot index (0-3, cycling if more than 4 tilings are
  // combined into one hint) per DISTINCT tilingId among `tiles`, in
  // first-seen order, so every tile from the same row-pair/col-pair
  // covering renders identically -- per the request that grouped tiles all
  // be one color, and distinct coverings get distinct colors so a player
  // combining several (as rule 3 does) can tell them apart. The index is
  // shared by TILE_OUTLINE_COLORS (outline) and HINT_SOURCE_VARIANTS (cell
  // tint), which are deliberately index-matched -- see constants.js.
  p._colorSlotsForTiles = function (tiles) {
    const slotByTilingId = new Map();
    for (const t of tiles) {
      if (!slotByTilingId.has(t.tilingId)) {
        slotByTilingId.set(t.tilingId, slotByTilingId.size % TILE_OUTLINE_COLORS.length);
      }
    }
    return slotByTilingId;
  };

  // Shared by hintTileSingleEmpty/hintTileTwoEmptyDot/hintTileDisjointQuotaFill:
  // outlines EVERY tile passed in `outlineTiles` (the full covering(s), for
  // context -- so the player can see the K-tiles-for-K-stars argument that
  // makes them trustworthy), but only highlights `highlightTiles` (the
  // specific tile(s) the CURRENT deduction actually turns on). Highlighting
  // every tile in a covering got noisy fast once a hint could combine
  // several coverings at once (rule 3's row-pair + column-pair case) and
  // didn't even help for rule 1/2, where the other K-1 sibling tiles aren't
  // individually part of the argument for THIS specific cell -- only the
  // one relevant tile is. Cells already getting a `marks` color are
  // dropped from highlights so a cell never gets two conflicting classes.
  //
  // `alsoOnBoard` (optional board index): the board where the conclusion is
  // drawn. Tiles the deduction turns on (highlightTiles) are drawn there too,
  // in the same color, even when they came from another board's regions --
  // so the evidence sits right next to the cells it explains.
  p._tileOutlinesAndHighlights = function (outlineTiles, highlightTiles, excludeFromHighlights, alsoOnBoard) {
    const exclude = new Set(excludeFromHighlights);
    const slotByTilingId = this._colorSlotsForTiles(outlineTiles);
    const baseBoardsFor = this._tileBoardAssigner(outlineTiles);

    // Draw order (later = on top): context tiles first -- row/column-pair
    // band tiles, then region/line tiles -- and the tiles the deduction
    // actually turns on LAST, so their outline is never hidden under (or
    // mistaken for) a neighboring tiling's overlapping box.
    const comboKeys = new Set(highlightTiles.map(t => this._groupKey(t.cells)));
    const boardsFor = t => {
      const boards = baseBoardsFor(t);
      if (alsoOnBoard === undefined || !boards || boards.includes(alsoOnBoard)) return boards;
      return comboKeys.has(this._groupKey(t.cells)) ? [...boards, alsoOnBoard] : boards;
    };
    const rank = t => comboKeys.has(this._groupKey(t.cells)) ? 2
      : (t.tilingKind === 'region' || t.tilingKind === 'row' || t.tilingKind === 'column') ? 1 : 0;
    const ordered = outlineTiles
      .map((t, i) => ({ t, i }))
      .sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i)
      .map(e => e.t);

    return {
      tileOutlines: ordered.map(t => {
        const boards = boardsFor(t);
        return {
          topLeftIdx: t.topLeftIdx,
          color: TILE_OUTLINE_COLORS[slotByTilingId.get(t.tilingId)],
          ...(boards ? { boards } : {}),
          // Region and single-line tiles shrink to hug their actual empty
          // cells (less overlap with neighboring tiles' boxes); row-pair/
          // column-pair band tiles keep the full 2x2 box.
          ...(t.tilingKind === 'region' || t.tilingKind === 'row' || t.tilingKind === 'column'
            ? { cells: this._tileShapeCells(t) } : {})
        };
      }),
      highlights: highlightTiles.flatMap(t => {
        const boards = boardsFor(t);
        return t.cells.filter(c => !exclude.has(c))
          .map(idx => ({
            idx, color: HINT_SOURCE_VARIANTS[slotByTilingId.get(t.tilingId)],
            ...(boards ? { boards } : {})
          }));
      })
    };
  };

  // The cells a shrunken tile outline should enclose: the tile's own empty
  // cells. For two DIAGONALLY opposite cells (not edge-contiguous) the
  // renderer draws a "bowtie": the two cells joined through a narrow neck at
  // their shared corner (see _tileShapePath).
  p._tileShapeCells = function (tile) {
    return tile.cells;
  };

  // Which boards each tile is drawn on. Row/column-pair (and single-line)
  // tiles are plain geometry, valid on every board; a REGION tile only
  // means something on its own region's board. When a hint mixes both, the
  // region tiles stay on their own board and the board-agnostic tiles move
  // to whichever board(s) have no region tile, so the two tile sets don't
  // pile onto each other (if every board hosts a region tile, they go
  // everywhere and rely on draw order). Hints with no region tiles are
  // untouched: returns undefined for "every board".
  p._tileBoardAssigner = function (tiles) {
    const regionBoards = new Set(tiles.filter(t => t.boardIdx !== undefined).map(t => t.boardIdx));
    if (regionBoards.size === 0) return () => undefined;
    const free = this.boardIndices.filter(b => !regionBoards.has(b));
    const agnosticBoards = free.length > 0 ? free : this.boardIndices;
    return t => (t.boardIdx !== undefined ? [t.boardIdx] : agnosticBoards);
  };

  // "row pair" / "column pair" -- spelled out per-hint (rule 1/2 always
  // know the single tiling's axis) instead of the ambiguous "row/column
  // pair", per user feedback that the slash reads as "which one do you
  // mean?" rather than "one of these two".
  p._axisPairLabel = function (axis) {
    return axis === 'row' ? 'row pair' : 'column pair';
  };

  // Rule 1 (2★+, Hard): a confirmed tile with only 1 empty cell means
  // that cell IS the star. Shows the tile's whole originating tiling (not
  // just the one tile), so the player can see the covering argument that
  // makes it trustworthy -- see _confirmedTilesImpl's comment.
  //
  // A tiling can confirm MORE than one single-empty tile at once (e.g. two
  // different tiles in the same K-tile covering both happen to already
  // have only 1 empty cell) -- those all get combined into ONE hint here,
  // rather than one hint per tile forcing the player to cycle through
  // sibling forced-stars from the exact same covering one at a time.
  // Opening sentence of the two row/column-pair tiling hints below, naming
  // the pair ("rows 3 and 4"). A band's tiles carry their own top-left
  // cell, from which the pair's first line follows.
  p._tilingIntro = function (tiling, K) {
    const axisLabel = tiling.axis === 'row' ? 'Row' : 'Column';
    const first = tiling.axis === 'row'
      ? Math.floor(tiling.tiles[0].topLeftIdx / this.n)
      : tiling.tiles[0].topLeftIdx % this.n;
    const pair = this._describeLines(axisLabel, [first, first + 1]);
    return K === 1
      ? `${this._cap(pair)} still need 1 star, and their empty cells fit in this one tile.`
      : `${this._cap(pair)} still need ${K} stars, split into these ${K} tiles — one each.`;
  };

  p.hintTileSingleEmpty = function () {
    const seenMarks = new Set(); // markIdx already claimed by an earlier tiling
    const hints = [];
    for (const tiling of this._confirmedTiles()) {
      const matchingTiles = tiling.tiles.filter(t => t.cells.length === 1 && !seenMarks.has(t.cells[0]));
      if (matchingTiles.length === 0) continue;

      const markIdxs = matchingTiles.map(t => t.cells[0]).sort((a, b) => a - b);
      markIdxs.forEach(idx => seenMarks.add(idx));

      const K = tiling.tiles.length;
      const { tileOutlines, highlights } = this._tileOutlinesAndHighlights(tiling.tiles, matchingTiles, markIdxs);
      const forceText = matchingTiles.length === 1
        ? "This tile has only one empty cell left, so that cell must be a star."
        : `These ${matchingTiles.length} tiles each have only one empty cell left, so those cells must be stars.`;

      hints.push({
        description: `${this._tilingIntro(tiling, K)} ${forceText}`,
        highlights,
        marks: markIdxs.map(idx => ({ idx, color: HINT_COLOR.TARGET_STAR })),
        tileOutlines,
        boardIdx: undefined
      });
    }
    if (hints.length === 0) return null;
    hints.sort((a, b) => a.marks[0].idx - b.marks[0].idx);
    return hints;
  };

  // Rule 2 (2★+, Hard): a confirmed tile with exactly 2 empty cells
  // (always mutually touching, since every pair of cells in a 2x2 box
  // touches) holds exactly 1 star, at one of those two cells -- whichever
  // it turns out to be. Any OTHER cell touching BOTH of them would touch
  // that star no matter which of the two it ends up being, so it must be
  // a dot. Shows the tile's whole originating tiling, same as rule 1.
  //
  // Same combining as rule 1 above: a tiling can have more than one
  // 2-empty tile that each produce a dot deduction, so they're merged into
  // one hint per tiling -- the union of every contributing tile's own
  // target cells, deduped (two different tiles can happen to share a
  // target cell that touches both of them).
  p.hintTileTwoEmptyDot = function () {
    const seenKeys = new Set(); // "targets|tile cells" already claimed by an earlier tiling
    const hints = [];
    for (const tiling of this._confirmedTiles()) {
      const matchingTiles = [];
      const targetSet = new Set();
      for (const tile of tiling.tiles) {
        if (tile.cells.length !== 2) continue;
        const [a, b] = tile.cells;
        const targets = this.getNeighbors(a).filter(i =>
          this._cellsAdjacent(b, i) && !tile.cells.includes(i) && this.vState(i) === CELL.NONE
        );
        if (targets.length === 0) continue;
        const key = this._groupKey(targets) + '|' + this._groupKey(tile.cells);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        matchingTiles.push(tile);
        targets.forEach(t => targetSet.add(t));
      }
      if (matchingTiles.length === 0) continue;

      const targetList = [...targetSet].sort((a, b) => a - b);
      const K = tiling.tiles.length;
      const { tileOutlines, highlights } = this._tileOutlinesAndHighlights(tiling.tiles, matchingTiles, targetList);
      // The "marked cell(s)" count here is targetList.length -- the total
      // number of distinct target cells -- not matchingTiles.length (the
      // number of tiles), which is a different count and can differ from
      // it (e.g. several tiles sharing one deduped target, or one tile
      // with several touching targets).
      const dotText = matchingTiles.length === 1
        ? `This tile needs one star, which cannot happen if a star is placed at ${targetList.length === 1 ? 'the marked cell' : 'any of the marked cells'}.`
        : `These ${matchingTiles.length} tiles each need one star, which cannot happen if a star is placed at ${targetList.length === 1 ? 'the marked cell' : 'any of the marked cells'}.`;

      hints.push({
        description: `${this._tilingIntro(tiling, K)} ${dotText}`,
        highlights,
        marks: targetList.map(idx => ({ idx, color: HINT_COLOR.TARGET })),
        tileOutlines,
        boardIdx: undefined
      });
    }
    if (hints.length === 0) return null;
    hints.sort((a, b) => a.marks[0].idx - b.marks[0].idx);
    return hints;
  };

  // Backtracking search for k mutually disjoint tiles among `tiles` (each
  // { cells, topLeftIdx }). Returns the combo (array of k tiles) if found,
  // else null.
  p._findDisjointTileCombo = function (tiles, k, accept = null) {
    const backtrack = (start, chosen, used) => {
      if (chosen.length === k) return !accept || accept(chosen) ? chosen : null;
      for (let idx = start; idx < tiles.length; idx++) {
        const t = tiles[idx];
        if (t.cells.some(c => used.has(c))) continue;
        const result = backtrack(idx + 1, [...chosen, t], new Set([...used, ...t.cells]));
        if (result) return result;
      }
      return null;
    };
    return backtrack(0, [], new Set());
  };

  // Shared by hintTileQuotaFillSingle (Hard, K=1) and
  // hintTileDisjointQuotaFill (Expert, K>1): for a row/column/region (any
  // board) needing K more stars, if K mutually disjoint confirmed tiles are
  // all subsets of its remaining empties, those tiles collectively account
  // for all K stars -- so every other empty cell in the unit must be a dot.
  // Split into two tiers by K: spotting a single tile that already covers a
  // unit's whole remaining need (K=1) is a much smaller ask than combining
  // several disjoint tiles at once (K>1).
  p._tileQuotaFillCandidates = function (wantSingle) {
    const allTiles = this._allConfirmedTilesFlat();
    const candidates = [];
    for (const unit of this.units) {
      const stars = unit.indices.filter(i => this.vState(i) === CELL.STAR).length;
      const k = this.starsPerGroup - stars;
      if (k <= 0) continue;
      if (wantSingle ? k !== 1 : k <= 1) continue;
      const avail = new Set(unit.indices.filter(i => this.vState(i) === CELL.NONE));
      if (avail.size <= k) continue;

      const relevant = allTiles.filter(t => t.cells.every(c => avail.has(c)));
      if (relevant.length < k) continue;

      const combo = this._findDisjointTileCombo(relevant, k);
      if (!combo) continue;

      const covered = new Set(combo.flatMap(t => t.cells));
      const targets = [...avail].filter(i => !covered.has(i));
      if (targets.length === 0) continue;

      candidates.push({ unit, combo, targets });
    }
    return candidates;
  };

  // Builds hint objects for a list of { unit, combo, targets } candidates
  // (see _tileQuotaFillCandidates), showing each combo tile's full
  // originating tiling for context -- same pattern as hintTileSingleEmpty/
  // hintTileTwoEmptyDot.
  p._formatTileQuotaFillHints = function (candidates) {
    if (candidates.length === 0) return null;
    const sorted = [...candidates].sort((a, b) => (a.targets[0] ?? 0) - (b.targets[0] ?? 0));

    return sorted.map(({ unit, combo, targets }) => {
      // combo tiles can come from different coverings (row/column pairs
      // or regions) --
      // expand each one out to its full sibling tile set (see
      // _displayTilesForCombo) so the player can see why every combo tile
      // is trustworthy. Only the combo tiles themselves get highlighted,
      // though (via _tileOutlinesAndHighlights' highlightTiles param) --
      // they're the ones actually inside THIS region/unit and doing the
      // work for THIS deduction; a sibling tile from the same covering can
      // easily sit elsewhere on the board, and highlighting it too just
      // buries which cells the "still needs" argument is actually about.
      const displayTiles = this._displayTilesForCombo(combo);
      const { tileOutlines, highlights } = this._tileOutlinesAndHighlights(displayTiles, combo, targets, unit.boardIdx);

      // A region is worth outlining (its shape isn't obvious from the
      // tiles alone); a row or column is not -- the tiles all sit in it and
      // the marked dots are the rest of it, so an amber band across the
      // whole line was just clutter.
      const kind = this._unitKind(unit);
      const unitPhrase = kind === 'region' ? 'the outlined region' : this._unitRef(unit);
      // "still needs" once the unit already holds some of its stars, so the
      // count reads as the REMAINING need, not the unit's full quota.
      const needsWord = unit.indices.some(i => this.vState(i) === CELL.STAR) ? 'still needs' : 'needs';
      // Anchor boardIdx only when the target unit and every tile in the combo
      // belong to a single board (never when tiles come from a different board
      // than a region target, which is a cross-board deduction).
      const allBoards = new Set([unit.boardIdx, ...combo.map(t => t.boardIdx)].filter(b => b !== undefined));
      const hasConcreteBoards = unit.boardIdx !== undefined || combo.every(t => t.boardIdx !== undefined);
      const hintBoardIdx = allBoards.size === 1 && hasConcreteBoards ? [...allBoards][0] : undefined;
      return {
        description: combo.length === 1
          ? `The highlighted tile holds the star ${unitPhrase} ${needsWord}.`
          : `The ${combo.length} highlighted tiles each hold one star, accounting for ${combo.length === 2 ? 'both' : `all ${combo.length}`} stars ${unitPhrase} ${needsWord}.`,
        highlights,
        marks: targets.map(idx => ({ idx, color: HINT_COLOR.TARGET })),
        tileOutlines,
        // The region the tiles are filling. Amber, since the tiles
        // themselves already cycle through every TILE_OUTLINE_COLORS hue.
        regionOutlines: kind === 'region' ? this._outlineEntriesFor(unit, 'amber') : [],
        boardIdx: hintBoardIdx
      };
    });
  };

  // Rule 3a (2★+, Hard): the K=1 special case of tile-quota-fill -- a
  // single confirmed tile already accounts for a unit's entire remaining
  // need (it's down to its last star), so every other empty cell in the
  // unit must be a dot.
  p.hintBandTileQuotaFillSingle = function () {
    return this._formatTileQuotaFillHints(this._tileQuotaFillCandidates(true));
  };

  // -- Tile sees too much, multi-star (2★+, Hard, toward the end) -------------
  //
  // The 2★+ generalization of hintTileSeesTooMuch (1★, solver-rules-
  // single.js): a confirmed tile with exactly 3 empty cells, or 2
  // diagonally-opposite ones, guarantees its 1 star lands at one of those
  // candidates. For 1★, "sees" (_externalCellsSeeingAll: touching, OR
  // sharing a row/column) always means "conflicts", since a 1★ row/column
  // only ever needs 1 star -- any other cell in that same line can never
  // ALSO be a star. For 2★+, sharing a row/column does NOT automatically
  // conflict (that line may still have room for more than one star) --
  // UNLESS this specific candidate's placement would exhaust the line's
  // remaining quota (its last needed star), in which case every other
  // cell in that line becomes a dot too, same as always.
  //
  // So an external cell is forced to be a dot only if, for EVERY one of
  // the tile's candidates, EITHER the external cell touches it
  // (unconditional, quota-independent -- ordinary adjacency), OR the
  // external cell shares that candidate's row (or column) AND placing a
  // star there would complete that row (or column) -- which then dots
  // the rest of it, external cell included.
  p._wouldFinishLine = function (idx, axis) {
    const n = this.n, quota = this.starsPerGroup;
    const lineIndices = axis === 'row' ? this.axisIndices.Row[Math.floor(idx / n)] : this.axisIndices.Column[idx % n];
    const stars = lineIndices.filter(i => this.vState(i) === CELL.STAR).length;
    return stars === quota - 1;
  };

  // Whether external cell `t` is ruled out by candidate `c` specifically
  // (touches it outright, or shares c's row/column and c's placement
  // would complete that line) -- see the section comment above.
  p._externalConflictsWithCandidate = function (t, c) {
    if (this._cellsAdjacent(t, c)) return true;
    const n = this.n;
    if (Math.floor(t / n) === Math.floor(c / n) && this._wouldFinishLine(c, 'row')) return true;
    if ((t % n) === (c % n) && this._wouldFinishLine(c, 'col')) return true;
    return false;
  };

  p.hintBandTileSeesTooMuchMulti = function () {
    const seenKeys = new Set(); // "targets|tile cells" already claimed by an earlier tiling
    const hints = [];
    for (const tiling of this._confirmedTiles()) {
      const matchingTiles = [];
      const targetSet = new Set();
      for (const tile of tiling.tiles) {
        if (tile.cells.length !== 3 && !this._isDiagonalTilePair(tile.cells)) continue;

        const targets = [];
        for (let i = 0; i < this.n * this.n; i++) {
          if (this.vState(i) !== CELL.NONE || tile.cells.includes(i)) continue;
          if (tile.cells.every(c => this._externalConflictsWithCandidate(i, c))) targets.push(i);
        }
        if (targets.length === 0) continue;

        const key = this._groupKey(targets) + '|' + this._groupKey(tile.cells);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        matchingTiles.push(tile);
        targets.forEach(t => targetSet.add(t));
      }
      if (matchingTiles.length === 0) continue;

      const targetList = [...targetSet].sort((a, b) => a - b);
      const { tileOutlines, highlights } = this._tileOutlinesAndHighlights(tiling.tiles, matchingTiles, targetList);
      hints.push({
        description: this._tilingIntro(tiling, tiling.tiles.length),
        highlights,
        marks: targetList.map(idx => ({ idx, color: HINT_COLOR.TARGET })),
        tileOutlines,
        boardIdx: undefined
      });
    }
    if (hints.length === 0) return null;
    hints.sort((a, b) => a.marks[0].idx - b.marks[0].idx);
    return hints;
  };

  // Rule 3b (2★+, Expert): the general K>1 case -- K mutually disjoint
  // confirmed tiles together account for all K stars a unit still needs.
  p.hintBandTileDisjointQuotaFill = function () {
    return this._formatTileQuotaFillHints(this._tileQuotaFillCandidates(false));
  };

  // -- Tile pair quota fill (1★ AND 2★+, Expert/Grandmaster) -------------------
  //
  // Rule 4 (see the "Tiles" section comment above hintTileSingleEmpty; this
  // one is shared by both star-count families, unlike the rest of the
  // Tiles rules, which each got their own 1★/2★+ variant). A confirmed
  // tile is normally used within its OWN row-pair/column-pair band (e.g.
  // hintTileQuotaFillSingle/hintTileDisjointQuotaFill combine tiles from
  // the SAME band to fill one row/column/region's quota). This rule
  // instead combines tiles from DIFFERENT column-pair bands that happen to
  // land in the SAME row-pair window (or symmetrically, different row-pair
  // bands landing in the same column-pair window): each such tile still
  // guarantees exactly 1 star, computed independently of the others, but
  // if enough of them (from unrelated bands) land in the same 2-row (or
  // 2-column) window to add up to that window's own remaining need, every
  // other empty cell in that window must be a dot -- the window's whole
  // quota is already spoken for.
  //
  // E.g. columns B+C's own tiling puts one of its tiles at rows 5-6, and
  // (unrelated) columns E+F's own tiling ALSO puts one of its tiles at
  // rows 5-6. Neither band's tiling has anything to do with the other, but
  // together their rows-5-6 tiles account for both stars rows 5-6 need
  // (1★: one each) -- so every other empty cell in rows 5-6 (outside
  // either tile) is a dot.
  //
  // Slotted at the start of Expert for both families: spotting a single
  // band's own tiles is Hard-tier work, but noticing that SEVERAL
  // unrelated bands' tiles happen to converge on the same row/column-pair
  // window is a step up -- there's no shared tiling to visually anchor the
  // observation the way hintTileQuotaFillSingle/Disjoint have.
  //
  // Split by combo size: exactly 2 independent tiles converging stays
  // Expert (hintTilePairQuotaFill), but 3-OR-MORE independent tiles
  // converging on the same window is a bigger inferential leap again --
  // that case is Grandmaster (hintTilePairQuotaFillGrandmaster, in the
  // Grandmaster section of _getMultiStarRuleList below).

  // Every confirmed tile whose ORIGINATING band ran along `bandAxis`
  // ('col' for a column-pair band, 'row' for a row-pair band), grouped by
  // the OTHER axis's window it lands in (a column-pair band's tiles are
  // grouped by which row-pair they occupy, and vice versa) -- exactly the
  // window this rule tries to fill. Returns a Map: window start index ->
  // [tile, ...].
  //
  // Deliberately does NOT source from _allConfirmedTilesFlat(): that
  // dedupes purely by cell-set, which silently drops window information a
  // tile can genuinely have more than one of. When a box's "extra"
  // column/row is already fully decided, two different box positions --
  // e.g. columns A/B and columns B/C -- can both collapse to the exact
  // same surviving empty cells (say, just {B6, B7}) once column A (or C)
  // has nothing left empty to contribute. Those two box positions belong
  // to DIFFERENT windows (0/1 vs 1/2) of the OTHER axis, and both are
  // legitimately confirmed -- but a cells-only dedup keeps only whichever
  // one _confirmedTilesImpl happened to enumerate first, discarding the
  // other window's registration entirely. That's exactly the parity gap
  // found against Python's rule_tile_pair_quota_fill (which recomputes
  // fresh per band_axis and dedupes on (cells, window), not cells alone --
  // see _confirmed_tiles_with_window in rules_multi_star.py) on a real
  // stuck 9x9/2★ board: the missing window meant this rule couldn't find
  // enough disjoint tiles to fill the quota, even though Python's
  // equivalent did. Iterating _confirmedTiles() directly (one entry per
  // TILING, not deduped across tilings) and keying the dedup on
  // `${windowStart}|${cells}` instead preserves every window a tile is
  // legitimately confirmed for, while still collapsing literal repeats of
  // the same (cells, window) pair from different tilings.
  p._tilesByPairWindow = function (bandAxis) {
    const n = this.n;
    const byWindow = new Map();
    const seen = new Set();
    for (const { tiles, axis } of this._confirmedTiles()) {
      if (axis !== bandAxis) continue;
      for (const tile of tiles) {
        const topRow = Math.floor(tile.topLeftIdx / n), leftCol = tile.topLeftIdx % n;
        const windowStart = bandAxis === 'col' ? topRow : leftCol;
        const key = `${windowStart}|${this._groupKey(tile.cells)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (!byWindow.has(windowStart)) byWindow.set(windowStart, []);
        byWindow.get(windowStart).push(tile);
      }
    }
    return byWindow;
  };

  // bandAxis: 'col' looks for column-pair tiles filling a ROW-pair's
  // quota; 'row' looks for row-pair tiles filling a COLUMN-pair's quota
  // (the symmetric case) -- see the section comment above.
  // minTiles/maxTiles restricts to windows whose combo needs exactly this
  // many disjoint tiles (`needed` below IS the combo size, since
  // _findDisjointTileCombo only ever returns a combo of exactly `needed`
  // tiles). Combining exactly 2 independent tiles into one argument
  // (hintTilePairQuotaFill, Expert) is a materially smaller leap than
  // combining 3 or more (hintTilePairQuotaFillGrandmaster) -- see both
  // functions below.
  p._tilePairQuotaFillCandidates = function (bandAxis, minTiles = 2, maxTiles = Infinity) {
    const quota = this.starsPerGroup;
    const byWindow = this._tilesByPairWindow(bandAxis);
    const targetAxisIndices = bandAxis === 'col' ? this.axisIndices.Row : this.axisIndices.Column;

    const candidates = [];
    for (const [windowStart, tiles] of byWindow) {
      const windowIndices = [...targetAxisIndices[windowStart], ...targetAxisIndices[windowStart + 1]];
      const starsInWindow = windowIndices.filter(i => this.vState(i) === CELL.STAR).length;
      const needed = 2 * quota - starsInWindow;
      if (needed <= 0) continue;
      if (needed < minTiles || needed > maxTiles) continue;

      const combo = this._findDisjointTileCombo(tiles, needed);
      if (!combo) continue;

      const covered = new Set(combo.flatMap(t => t.cells));
      const targets = windowIndices.filter(i => this.vState(i) === CELL.NONE && !covered.has(i));
      if (targets.length === 0) continue;

      candidates.push({ bandAxis, combo, targets, windowStart });
    }
    return candidates;
  };

  // Shared by hintTilePairQuotaFill/hintTilePairQuotaFillGrandmaster: turns
  // a list of candidates (already filtered to the desired tile-count range)
  // into hints.
  p._formatTilePairQuotaFillHints = function (candidates) {
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => (a.targets[0] ?? 0) - (b.targets[0] ?? 0));

    // Same "show each combo tile's whole originating tiling for context"
    // approach as _formatTileQuotaFillHints, since these combo tiles can
    // come from several DIFFERENT tilings here even more often than that
    // rule (that's the whole point -- unrelated bands converging on one
    // window).
    return candidates.map(({ bandAxis, combo, targets, windowStart }) => {
      const displayTiles = this._displayTilesForCombo(combo);
      const { tileOutlines, highlights } = this._tileOutlinesAndHighlights(displayTiles, combo, targets);

      // The pair being filled, named the same way renderer.js labels its
      // axes: rows by 1-indexed number, columns by letter.
      const pairName = this._describeLines(bandAxis === 'col' ? 'Row' : 'Column', [windowStart, windowStart + 1]);

      return {
        description: `Each highlighted tile holds exactly one star, which satisfies ${pairName}.`,
        highlights,
        marks: targets.map(idx => ({ idx, color: HINT_COLOR.TARGET })),
        tileOutlines,
        boardIdx: undefined
      };
    });
  };

  // Rule 4 (Expert, 1★ and 2★+): exactly 2 disjoint tiles from unrelated
  // bands filling one pair-window's quota. See hintTilePairQuotaFillGrandmaster
  // for 3-or-more.
  p.hintTilePairQuotaFill = function () {
    const candidates = [
      ...this._tilePairQuotaFillCandidates('col', 2, 2),
      ...this._tilePairQuotaFillCandidates('row', 2, 2),
    ];
    return this._formatTilePairQuotaFillHints(candidates);
  };

  // Rule 4b (Grandmaster, 1★ and 2★+): the same argument as
  // hintTilePairQuotaFill, but combining THREE OR MORE independent tiles
  // (each from its own unrelated band) into one pair-window's quota,
  // rather than just two. Two independent tiles happening to land in the
  // same window is already a step up from a band's own (same-tiling) tile
  // rules -- three or more compounds that same leap again, so this is
  // gated to Grandmaster instead of sharing Expert with the 2-tile case.
  p.hintTilePairQuotaFillGrandmaster = function () {
    const candidates = [
      ...this._tilePairQuotaFillCandidates('col', 3),
      ...this._tilePairQuotaFillCandidates('row', 3),
    ];
    return this._formatTilePairQuotaFillHints(candidates);
  };

  // -- Region tiles: shared machinery (2★+) ----------------------------------------
  //
  // Besides the row-pair/column-pair BAND tilings above, a region still
  // needing K stars whose empties can be partitioned into exactly K CLIQUES
  // (cells that all mutually touch, i.e. subsets of one 2x2 box) confirms
  // tiles by the very same pigeonhole argument -- K stars needed, K groups
  // that can each hold at most 1, so each group holds exactly 1. Used by the
  // region-tile rules below (regionTileStar/Dots/LineFill).
  //
  // (Mixed rules combining band, region, and line tiles were tried and
  // removed -- the hints stacked too many overlapping coverings for the few
  // deductions they added. See tools/tile_sources_*.py for the experiments.)

  // Every partition of `empties` into exactly k cliques. Each partition is a
  // list of cell-index arrays. Empty if none exists (e.g. the unit's
  // minimum clique cover is bigger than k). Capped, so a pathological unit
  // can only lose tiles (never gain a wrong one).
  p._cliquePartitions = function (empties, k, cap = 500) {
    const cells = [...empties].sort((a, b) => a - b);
    if (k <= 0 || cells.length < k || cells.length > 4 * k) return [];
    const adj = new Map(cells.map(c => [c, new Set(this.getNeighbors(c))]));

    // Every clique containing x within `rest` (size 1..4, x first).
    const groupsFor = (x, rest) => {
      const partners = rest.filter(c => adj.get(x).has(c));
      const groups = [];
      const grow = (start, chosen) => {
        groups.push([x, ...chosen]);
        if (chosen.length >= 3) return;
        for (let i = start; i < partners.length; i++) {
          const c = partners[i];
          if (chosen.every(d => adj.get(d).has(c))) grow(i + 1, [...chosen, c]);
        }
      };
      grow(0, []);
      return groups;
    };

    const memo = new Map();
    const feasible = (rem, kLeft) => {
      if (rem.length === 0) return kLeft === 0;
      if (kLeft === 0 || rem.length > 4 * kLeft || rem.length < kLeft) return false;
      const key = `${kLeft}|${rem.join(',')}`;
      if (memo.has(key)) return memo.get(key);
      const [x, ...rest] = rem;
      let ok = false;
      for (const g of groupsFor(x, rest)) {
        const gs = new Set(g);
        if (feasible(rest.filter(c => !gs.has(c)), kLeft - 1)) { ok = true; break; }
      }
      memo.set(key, ok);
      return ok;
    };
    if (!feasible(cells, k)) return [];

    const partitions = [];
    const walk = (rem, kLeft, acc) => {
      if (partitions.length >= cap) return;
      if (rem.length === 0) { if (kLeft === 0) partitions.push(acc.slice()); return; }
      const [x, ...rest] = rem;
      for (const g of groupsFor(x, rest)) {
        const gs = new Set(g);
        const next = rest.filter(c => !gs.has(c));
        if (!feasible(next, kLeft - 1)) continue;
        acc.push(g);
        walk(next, kLeft - 1, acc);
        acc.pop();
      }
    };
    walk(cells, k, []);
    return partitions;
  };

  // Top-left cell of a 2x2 box containing every cell in `cells` (they
  // always fit in one: a clique is a subset of a 2x2 box). Clamped so the
  // box stays on the board -- only used to position the tile outline.
  p._tileBoxTopLeft = function (cells) {
    const n = this.n;
    const minRow = Math.min(...cells.map(i => Math.floor(i / n)));
    const minCol = Math.min(...cells.map(i => i % n));
    return Math.min(minRow, n - 2) * n + Math.min(minCol, n - 2);
  };

  // Region/line tiles for one unit, as [{ cells, witness }] -- `witness` is
  // ONE full partition (tile objects sharing a tilingId) that confirms the
  // tile, kept so a hint can show the whole covering, same as band tiles.
  // Cached on the unit's own state (a unit's tiles never depend on cells
  // outside it).
  // `kOverride` is for a synthetic unit (a region-pair union, see
  // hintRegionPairTileStar) whose need isn't starsPerGroup minus its stars.
  p._unitTileEntries = function (unit, kOverride = null) {
    const stars = unit.indices.filter(i => this.vState(i) === CELL.STAR).length;
    const k = kOverride ?? (this.starsPerGroup - stars);
    if (k <= 0) return [];
    const empties = unit.indices.filter(i => this.vState(i) === CELL.NONE);
    if (empties.length < k || empties.length > 4 * k) return [];

    if (!this._unitTileEntriesCache) this._unitTileEntriesCache = new Map();
    const slot = `${unit.label}|${k}`;
    const stateKey = empties.join(',');
    const cached = this._unitTileEntriesCache.get(slot);
    if (cached && cached.stateKey === stateKey) return cached.value;

    const kind = this._unitKind(unit);
    const entries = new Map();
    this._cliquePartitions(empties, k).forEach((partition, pIdx) => {
      const tilingId = `${unit.label}#${pIdx}`;
      const witness = partition.map(group => {
        const cells = [...group].sort((a, b) => a - b);
        return { cells, topLeftIdx: this._tileBoxTopLeft(cells), tilingId, tilingKind: kind, boardIdx: unit.boardIdx };
      });
      for (const tile of witness) {
        const key = this._groupKey(tile.cells);
        if (!entries.has(key)) entries.set(key, { cells: tile.cells, rep: tile, witness });
      }
    });
    const result = [...entries.values()];
    this._unitTileEntriesCache.set(slot, { stateKey, value: result });
    return result;
  };

  // The full set of tiles to outline for a combo: each combo tile's whole
  // originating covering (deduped), so the player can see why every combo
  // tile holds exactly one star. Works for band tiles (looked up by
  // tilingId), and pool tiles carrying their own `witness`.
  p._displayTilesForCombo = function (combo) {
    const byTilingId = new Map();
    for (const { tiles } of this._confirmedTiles()) {
      for (const t of tiles) {
        if (!byTilingId.has(t.tilingId)) byTilingId.set(t.tilingId, tiles);
      }
    }
    const seen = new Set();
    const out = [];
    for (const t of combo) {
      const group = t.witness ?? byTilingId.get(t.tilingId) ?? [t];
      const id = group[0].tilingId;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(...group);
    }
    return out;
  };

  // Extra sentence explaining WHY outlined tiles hold exactly one star,
  // only when a region/row/column covering is involved (band coverings are
  // already what the base wording assumes, so pure-band hints are unchanged).

  // -- Region and line tiles on their own (2★+, Beginner) ----------------------------------
  //
  // The pure single-region version of the tile deductions: a region still
  // needing K stars whose empty cells split into K cliques (tiles) holds
  // exactly one star per tile. Two things follow from the tile alone:
  //  - a tile with just ONE empty cell: that cell is the star;
  //  - a tile of 2-3 empty cells: any other cell touching EVERY one of them
  //    touches that tile's star whichever cell it is, so it's a dot.
  // unitPlacementForced('weak') already finds both of these (it enumerates
  // the region's placements), which is why they sit immediately before its
  // 'all_stars' / 'dots' variants at the same tier and score -- same
  // deductions, but shown as the tiling that makes them obvious. K=1 with
  // the whole region in a 2x2 box is by far the commonest case. At most one
  // hint per region (the tiling marking the most cells). The line versions
  // (lineTileStar/Dots) do the same for a single row/column, whose tiles are
  // 1x2 dominoes or single cells.
  // The tiling (witness) whose tiles mark the most cells, among `entries`
  // (from _unitTileEntries): { id, group: { witness, matching, targets } } or
  // null. wantStar: tiles with ONE empty cell (the cell is the star, skipped
  // when the whole tiling is single cells -- unitPlacementForced's own
  // wording is the natural one there); otherwise tiles of 2-3 cells, whose
  // targets are the empty cells touching every one of them (dots). A unit can
  // have several similar tilings with similar deductions; show only the best
  // (first found on ties).
  p._bestTileGroup = function (entries, wantStar) {
    const byWitness = new Map();
    for (const entry of entries) {
      let targets;
      if (wantStar) {
        if (entry.cells.length !== 1 || entry.witness.every(t => t.cells.length === 1)) continue;
        targets = [entry.cells[0]];
      } else {
        if (entry.cells.length < 2) continue;
        const [first, ...others] = entry.cells;
        targets = this.getNeighbors(first).filter(i =>
          this.vState(i) === CELL.NONE && !entry.cells.includes(i)
          && others.every(c => this._cellsAdjacent(c, i)));
      }
      if (targets.length === 0) continue;
      const id = entry.witness[0].tilingId;
      if (!byWitness.has(id)) byWitness.set(id, { witness: entry.witness, matching: [], targets: new Set() });
      const group = byWitness.get(id);
      group.matching.push(entry.rep);
      targets.forEach(t => group.targets.add(t));
    }
    let best = null;
    for (const [id, group] of byWitness) {
      if (!best || group.targets.size > best.group.targets.size) best = { id, group };
    }
    return best;
  };

  p._regionTileHints = function (wantStar, lines = false) {
    const hints = [];
    const seenWitness = new Set();
    for (const unit of this.units) {
      // Region units, or (lines = true) single rows/columns, whose tiles are
      // dominoes: 1 empty cell or 2 touching ones.
      if ((unit.boardIdx === undefined) !== lines) continue;
      const kind = this._unitKind(unit);
      const best = this._bestTileGroup(this._unitTileEntries(unit), wantStar);
      for (const [id, { witness, matching, targets }] of best ? [[best.id, best.group]] : []) {
        if (seenWitness.has(id)) continue;
        seenWitness.add(id);
        const targetList = [...targets].sort((a, b) => a - b);
        const { tileOutlines, highlights } = this._tileOutlinesAndHighlights(witness, matching, targetList);
        const K = witness.length;
        const subject = lines ? this._unitRef(unit) : 'the outlined region';
        hints.push({
          description: K === 1
            ? `The empty cells of ${subject} form one tile, which holds exactly one star.`
            : `Each tile in ${subject} holds exactly one star.`,
          highlights,
          marks: targetList.map(idx => ({ idx, color: wantStar ? HINT_COLOR.TARGET_STAR : HINT_COLOR.TARGET })),
          tileOutlines,
          regionOutlines: this._outlineEntriesFor(unit, 'amber'),
          boardIdx: unit.boardIdx,
          observation: this._unitObservation(unit)
        });
      }
    }
    if (hints.length === 0) return null;
    hints.sort((a, b) => a.marks[0].idx - b.marks[0].idx);
    return hints;
  };

  p.hintRegionTileStar = function () { return this._regionTileHints(true); };
  p.hintRegionTileDots = function () { return this._regionTileHints(false); };
  // Same deductions for a single row/column tiled by 1x2 dominoes -- see the
  // section comment above; slotted right after the region versions.
  p.hintLineTileStar = function () { return this._regionTileHints(true, true); };
  p.hintLineTileDots = function () { return this._regionTileHints(false, true); };

  // -- Region tiles fill a row/column (2★+) --------------------------------------
  //
  // A row/column still needing K stars, with K disjoint REGION tiles lying
  // entirely inside it: each tile holds exactly one star, so together they
  // account for all K and every other empty cell in the line is a dot.
  // Only region tiles count -- a single row/column's own "domino" tiles
  // would cover the whole line (nothing to dot), and band tiles are the
  // harder Hard-tier rules.
  //
  // Two rules share this body. regionTileLineFill (end of Medium) only
  // combines tiles from ONE board's regions at a time -- easy to spot, since
  // you only ever look at one board's coloring. regionTileLineFillCross
  // (Hard, right after regionSubsetHard) may also mix tiles from both boards'
  // regions to reach K, which means holding both colorings in mind at once.
  p._regionTileLineFillHints = function (crossBoard) {
    // Tiles by board. The pool is keyed by (board, cells) so the same cell
    // set appearing on two boards stays two tiles for the single-board pass.
    const byBoard = new Map();
    for (const unit of this.units) {
      if (unit.boardIdx === undefined) continue;
      if (!byBoard.has(unit.boardIdx)) byBoard.set(unit.boardIdx, new Map());
      const pool = byBoard.get(unit.boardIdx);
      for (const e of this._unitTileEntries(unit)) {
        const key = this._groupKey(e.cells);
        if (!pool.has(key)) pool.set(key, { ...e.rep, cells: e.cells, witness: e.witness });
      }
    }
    if (byBoard.size === 0) return null;

    // Each entry is one tile list to search: a single board's tiles, or
    // (cross-board) every board's tiles together, deduped by cell set.
    let tileLists;
    if (crossBoard) {
      const all = new Map();
      for (const pool of byBoard.values()) {
        for (const [key, t] of pool) if (!all.has(key)) all.set(key, t);
      }
      tileLists = [[...all.values()]];
    } else {
      tileLists = [...byBoard.values()].map(pool => [...pool.values()]);
    }

    const candidates = [];
    for (const unit of this.units) {
      if (unit.boardIdx !== undefined) continue;
      const stars = unit.indices.filter(i => this.vState(i) === CELL.STAR).length;
      const k = this.starsPerGroup - stars;
      if (k <= 0) continue;
      const avail = new Set(unit.indices.filter(i => this.vState(i) === CELL.NONE));
      if (avail.size <= k) continue;
      for (const tiles of tileLists) {
        const inside = tiles.filter(t => t.cells.every(c => avail.has(c)));
        if (inside.length < k) continue;
        const combo = this._findDisjointTileCombo(inside, k);
        if (!combo) continue;
        const covered = new Set(combo.flatMap(t => t.cells));
        const targets = [...avail].filter(i => !covered.has(i));
        if (targets.length === 0) continue;
        candidates.push({ unit, combo, targets });
        break;
      }
    }
    return this._formatTileQuotaFillHints(candidates);
  };

  p.hintRegionTileLineFill = function () { return this._regionTileLineFillHints(false); };
  p.hintRegionTileLineFillCross = function () { return this._regionTileLineFillHints(true); };

  // -- Single-unit tiles: quota fill + sees-too-much (2★+) ---------------------------
  //
  // The band-tile rules (hintBandTileQuotaFillSingle/DisjointQuotaFill/
  // SeesTooMuchMulti) only use CONFIRMED BAND tiles -- a pair of adjacent
  // rows/columns that tiles cleanly. These are the same ideas run on
  // SINGLE-UNIT tiles instead: a region's empties split into exactly K
  // cliques, or a single row/column's empties split into exactly K
  // dominoes (see _unitTileEntries). Each such tile holds exactly one star,
  // same as a band tile. Not mixed with band tiles: each deduction below
  // draws from single-unit tiles only.
  //
  // The rule-list entries (hintTileQuotaFillSingle, hintTileDisjointQuotaFill,
  // hintTileSeesTooMuchMulti, at the end of this section) are wrappers
  // returning BOTH the band and the single-unit hints in one list, so the
  // hint cycler (which shuffles whatever list a rule returns) shows a mix of
  // the two kinds. Python port: rule_unit_tile_quota_fill_single /
  // _disjoint_quota_fill / rule_unit_tile_sees_too_much_multi in
  // rules_multi_star.py, each listed there just before its band counterpart
  // at the same tier and weight.

  // Every single-unit tile on the board (any region, row or column),
  // deduped by cell set. Each carries its originating partition ("witness").
  p._singleUnitTilePool = function () {
    const pool = new Map();
    for (const unit of this.units) {
      for (const e of this._unitTileEntries(unit)) {
        const key = this._groupKey(e.cells);
        if (!pool.has(key)) pool.set(key, { ...e.rep, cells: e.cells, witness: e.witness });
      }
    }
    return [...pool.values()];
  };

  // Same search as _tileQuotaFillCandidates, over single-unit tiles. A unit's
  // own tiling covers all its empties (nothing to dot), so keep searching
  // past it for a combo that leaves something -- see the Python rule.
  p._unitTileQuotaFillCandidates = function (wantSingle) {
    const allTiles = this._singleUnitTilePool();
    const candidates = [];
    for (const unit of this.units) {
      const stars = unit.indices.filter(i => this.vState(i) === CELL.STAR).length;
      const k = this.starsPerGroup - stars;
      if (k <= 0) continue;
      if (wantSingle ? k !== 1 : k <= 1) continue;
      const avail = new Set(unit.indices.filter(i => this.vState(i) === CELL.NONE));
      if (avail.size <= k) continue;

      const relevant = allTiles.filter(t => t.cells.every(c => avail.has(c)));
      if (relevant.length < k) continue;
      // Canonical tile order (lexicographic by cells), matching the Python rule.
      relevant.sort((a, b) => {
        for (let i = 0; i < Math.min(a.cells.length, b.cells.length); i++) {
          if (a.cells[i] !== b.cells[i]) return a.cells[i] - b.cells[i];
        }
        return a.cells.length - b.cells.length;
      });

      const combo = this._findDisjointTileCombo(relevant, k,
        chosen => chosen.reduce((n, t) => n + t.cells.length, 0) < avail.size);
      if (!combo) continue;

      const covered = new Set(combo.flatMap(t => t.cells));
      const targets = [...avail].filter(i => !covered.has(i));
      if (targets.length === 0) continue;
      candidates.push({ unit, combo, targets });
    }
    return candidates;
  };

  p.hintUnitTileQuotaFillSingle = function () {
    return this._formatTileQuotaFillHints(this._unitTileQuotaFillCandidates(true));
  };
  p.hintUnitTileDisjointQuotaFill = function () {
    return this._formatTileQuotaFillHints(this._unitTileQuotaFillCandidates(false));
  };

  // hintBandTileSeesTooMuchMulti's argument for single-unit tiles: a tile of
  // 3 empty cells, or 2 diagonal ones, holds one star at one of them, so any
  // other cell that conflicts with EVERY candidate (touches it, or shares its
  // row/column which that placement would complete) is a dot. Only region
  // tiles can qualify -- a row/column's dominoes are never 3 cells or
  // diagonal. One hint per tiling (witness) that has a matching tile.
  p.hintUnitTileSeesTooMuchMulti = function () {
    const hints = [];
    const seenKeys = new Set();
    const seenWitness = new Set();
    for (const unit of this.units) {
      const byWitness = new Map();
      for (const entry of this._unitTileEntries(unit)) {
        if (entry.cells.length !== 3 && !this._isDiagonalTilePair(entry.cells)) continue;
        const targets = [];
        for (let i = 0; i < this.n * this.n; i++) {
          if (this.vState(i) !== CELL.NONE || entry.cells.includes(i)) continue;
          if (entry.cells.every(c => this._externalConflictsWithCandidate(i, c))) targets.push(i);
        }
        if (targets.length === 0) continue;
        const key = this._groupKey(targets) + '|' + this._groupKey(entry.cells);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const id = entry.witness[0].tilingId;
        if (!byWitness.has(id)) byWitness.set(id, { witness: entry.witness, matching: [], targets: new Set() });
        const group = byWitness.get(id);
        group.matching.push(entry.rep);
        targets.forEach(t => group.targets.add(t));
      }
      for (const [id, { witness, matching, targets }] of byWitness) {
        if (seenWitness.has(id)) continue;
        seenWitness.add(id);
        const targetList = [...targets].sort((a, b) => a - b);
        const { tileOutlines, highlights } = this._tileOutlinesAndHighlights(witness, matching, targetList);
        const one = targetList.length === 1;
        hints.push({
          description: `${matching.length === 1 ? 'This tile needs' : `These ${matching.length} tiles each need`} one star, which cannot happen if a star is placed at ${one ? 'the marked cell' : 'any of the marked cells'}.`,
          highlights,
          marks: targetList.map(idx => ({ idx, color: HINT_COLOR.TARGET })),
          tileOutlines,
          regionOutlines: this._outlineEntriesFor(unit, 'amber'),
          boardIdx: unit.boardIdx,
          observation: this._unitObservation(unit)
        });
      }
    }
    if (hints.length === 0) return null;
    hints.sort((a, b) => a.marks[0].idx - b.marks[0].idx);
    return hints;
  };

  // Rule-list entries: band + single-unit hints in ONE list (see the section
  // comment above), same tier and score as the band rule each wraps.
  const bothKinds = (a, b) => {
    const all = [...(a ?? []), ...(b ?? [])];
    return all.length > 0 ? all : null;
  };
  p.hintTileQuotaFillSingle = function () {
    return bothKinds(this.hintBandTileQuotaFillSingle(), this.hintUnitTileQuotaFillSingle());
  };
  p.hintTileDisjointQuotaFill = function () {
    return bothKinds(this.hintBandTileDisjointQuotaFill(), this.hintUnitTileDisjointQuotaFill());
  };
  p.hintTileSeesTooMuchMulti = function () {
    return bothKinds(this.hintBandTileSeesTooMuchMulti(), this.hintUnitTileSeesTooMuchMulti());
  };

  // -- Tiles: partial tiling + trapped "bar" (2★+) -----------------------------------
  //
  // A sibling of rule 1/2/3 above, built on the SAME 2x2-tile pigeonhole
  // idea (_confirmedTilesImpl), but for bands where a COMPLETE tiling
  // doesn't exist. A row-pair or column-pair band's empties don't always
  // partition cleanly into exactly the K boxes the band needs -- e.g. a
  // run of consecutive "only one of the two lines is empty here"
  // positions of ODD length can never itself split into 2-wide boxes, no
  // matter how the rest of the band tiles. When that happens today,
  // _confirmedTilesImpl finds NOTHING for the whole band -- one bad
  // stretch throws away every tile the band's OTHER, perfectly tileable
  // portions could have confirmed.
  //
  // This rule instead looks for a PARTIAL tiling: some number of clean
  // boxes covering everything EXCEPT one contiguous "bar" -- a run where
  // only one of the band's two lines is empty at every position (so it's
  // a straight run of single cells, never two adjacent ones, i.e. a
  // simple path -- no two bar cells ever touch except consecutive ones in
  // the run). Those j boxes hold at most j stars between them (1 each,
  // same as always); the band needs k total; so the bar alone must hold
  // at least (k - j). That "at least m stars, non-adjacent, packed into
  // this specific path of cells" fact traps any OUTSIDE cell touching
  // enough of the bar to drop its own achievable max below that minimum --
  // same "guarantee -> trap" shape as hintRegionLinePartitionTrapped, just
  // with the guarantee coming from tile pigeonholing instead of a
  // cross-region quota sum.
  //
  // A single band can have several genuinely different valid splits (the
  // bar can sit at the start, the end, or in the middle, with tiled
  // stretches on either side) -- e.g. a real 17x17/4★ case with j=5 and a
  // 7-cell bar, ANOTHER with j=6 and a 5-cell bar, and a third with j=7
  // and a 3-cell bar, all for variations on the same idea. This searches
  // every contiguous candidate bar, not just the single "best" one, since
  // a smaller bar with a smaller guarantee can still trap a cell a bigger
  // bar's own (larger) guarantee doesn't reach (different cells touch
  // different bars). For a FIXED bar, though, only the tightest (largest)
  // guarantee is ever useful -- a looser one can never trap more than the
  // tightest already does -- so per bar this keeps only the smallest
  // achievable tile count.
  //
  // Verified against two real occurrences on 17x17_mono puzzle_7610
  // (#2001): a 5-tile/7-cell-bar case forcing >=3 (correctly traps one
  // cell) and a 6-tile/5-cell-bar case forcing >=2 (correctly traps a
  // different cell) -- both cross-checked against that puzzle's actual
  // solution, confirming neither trapped cell is really a star. Python
  // port: tools/scorer/rules_multi_star.py's matching section.

  // Every (offset, tileCount) reachable by cleanly tiling [0, offset) of
  // `hasEmpty` with the same singleton (only where NOT hasEmpty) / box (2
  // adjacent positions, at least one hasEmpty) rule _findTilings uses,
  // together with enough breadcrumbs to reconstruct one concrete tiling
  // for any specific reachable (offset, tileCount) pair (see
  // _reconstructPrefixBoxes). Needed because a FIXED hasEmpty pattern
  // doesn't tile with a unique box count the way a plain domino-counting
  // DP would assume -- e.g. hasEmpty [false,true,true,false] tiles as
  // either singleton+box+singleton (1 box) or box+box (2 boxes), both
  // ending at offset 4 -- so "can [0, offset) tile with exactly k boxes"
  // needs its own reachability search per count, not just "can it tile at
  // all". Returns one Map<count, {via, prevOffset, prevCount}> per offset
  // (index 0..n).
  p._prefixTilingDP = function (hasEmpty) {
    const n = hasEmpty.length;
    const reachable = Array.from({ length: n + 1 }, () => new Map());
    reachable[0].set(0, null);
    for (let offset = 0; offset < n; offset++) {
      for (const count of reachable[offset].keys()) {
        if (!hasEmpty[offset] && !reachable[offset + 1].has(count)) {
          reachable[offset + 1].set(count, { via: 'singleton', prevOffset: offset, prevCount: count });
        }
        if (offset + 1 < n && (hasEmpty[offset] || hasEmpty[offset + 1]) && !reachable[offset + 2].has(count + 1)) {
          reachable[offset + 2].set(count + 1, { via: 'box', prevOffset: offset, prevCount: count });
        }
      }
    }
    return reachable;
  };

  // Walks a _prefixTilingDP's breadcrumbs back from (endOffset, count) to
  // (0, 0), collecting the box-start offsets used along the way (same
  // shape _findTilings returns). Caller must already know (endOffset,
  // count) is reachable.
  p._reconstructPrefixBoxes = function (reachable, endOffset, count) {
    const boxes = [];
    let offset = endOffset, c = count;
    while (offset > 0) {
      const step = reachable[offset].get(c);
      if (step.via === 'box') boxes.unshift(step.prevOffset);
      offset = step.prevOffset;
      c = step.prevCount;
    }
    return boxes;
  };

  // Prefix/suffix max-non-touching-along-path arrays for pathCells, given
  // a FIXED blocked set (existing stars only -- NOT a candidate).
  // prefix[i] = best achievable using only pathCells[0:i]; suffix[i] =
  // best achievable using only pathCells[i:]. pathCells is always a
  // straight physical line -- exactly one cell per row/column of a
  // straight 2-line band, so only consecutive entries can ever touch --
  // a single outside candidate's neighbors among them are always a
  // contiguous index range [lo, hi] -- so "what's the max with existing
  // stars AND this one candidate both blocked" is just
  // prefix[lo] + suffix[hi + 1] (the two halves are independent:
  // excluding at least one position between them means they can never be
  // adjacent to each other). Turns hintTileBarTrapped's per-candidate
  // check from an O(barLen) rescan into an O(1) lookup after this
  // O(barLen) setup, done once per bar rather than once per candidate.
  // Python port: rules_multi_star.py's _tile_bar_prefix_suffix.
  p._tileBarPrefixSuffix = function (pathCells, blocked) {
    const blockedNeighbors = new Set();
    for (const b of blocked) for (const nb of this.getNeighbors(b)) blockedNeighbors.add(nb);
    const usable = pathCells.map(c => blockedNeighbors.has(c) ? 0 : 1);
    const n = pathCells.length;

    const prefix = new Array(n + 1).fill(0);
    let prev2 = 0, prev1 = 0;
    for (let i = 0; i < n; i++) {
      const cur = Math.max(prev1, prev2 + usable[i]);
      prefix[i + 1] = cur;
      prev2 = prev1;
      prev1 = cur;
    }

    const suffix = new Array(n + 1).fill(0);
    prev2 = 0; prev1 = 0;
    for (let i = n - 1; i >= 0; i--) {
      const cur = Math.max(prev1, prev2 + usable[i]);
      suffix[i] = cur;
      prev2 = prev1;
      prev1 = cur;
    }

    return { prefix, suffix };
  };

  p._tileBarFacts = function () {
    return this._cachedOnState('tileBarFacts', () => this._tileBarFactsImpl());
  };

  // Every (axis, lineIdx, tiles, barCells, need) fact across every
  // row-pair/column-pair band -- see this section's own comment above for
  // the reasoning. tiles is one concrete witness tiling (topLeftIdx +
  // cells per tile, same shape _confirmedTilesImpl produces) for the
  // SMALLEST tile count achieving that bar, since a smaller count means a
  // bigger (tighter) `need`.
  p._tileBarFactsImpl = function () {
    const n = this.n;
    const quota = this.starsPerGroup;
    const isEmpty = (i) => !this.voidIndices?.has(i) && this.vState(i) === CELL.NONE;
    const facts = [];

    for (const axis of ['row', 'col']) {
      for (let u = 0; u < n - 1; u++) {
        const lineA = [], lineB = [];
        for (let c = 0; c < n; c++) {
          if (axis === 'row') { lineA.push(u * n + c); lineB.push((u + 1) * n + c); }
          else { lineA.push(c * n + u); lineB.push(c * n + (u + 1)); }
        }

        const starsInBand = [...lineA, ...lineB].filter(i => this.vState(i) === CELL.STAR).length;
        const k = 2 * quota - starsInBand;
        if (k <= 0) continue;

        const isEmptyA = lineA.map(isEmpty), isEmptyB = lineB.map(isEmpty);
        const hasEmpty = lineA.map((_, c) => isEmptyA[c] || isEmptyB[c]);
        const width = lineA.map((_, c) => (isEmptyA[c] ? 1 : 0) + (isEmptyB[c] ? 1 : 0));

        const prefixDP = this._prefixTilingDP(hasEmpty);
        const reversedHasEmpty = hasEmpty.slice().reverse();
        const suffixDP = this._prefixTilingDP(reversedHasEmpty);

        for (let barStart = 0; barStart < n; barStart++) {
          // Once the prefix [0, barStart) itself can't be cleanly tiled at
          // all, no barEnd starting here can work either.
          if (prefixDP[barStart].size === 0) continue;
          for (let barEnd = barStart + 1; barEnd <= n; barEnd++) {
            let validBar = true;
            for (let c = barStart; c < barEnd; c++) {
              if (!hasEmpty[c] || width[c] !== 1) { validBar = false; break; }
            }
            // Also require the whole bar to be confined to a single one of
            // the pair's two lines. A bar that alternates -- some
            // positions drawn from lineA, others from lineB -- is still a
            // genuine simple path (consecutive cells stay diagonally
            // adjacent either way, so the max-non-touching DP is unaffected)
            // and the deduction is just as sound, but highlighted it reads
            // as the marked strip jumping between rows/columns, which is
            // confusing even when correct. Skipping it costs nothing: the
            // search tries every barStart/barEnd independently, so the same
            // final target is generally still reachable via a same-line bar
            // with one more tile absorbing the flip point instead.
            if (validBar) {
              const barSide = isEmptyA[barStart];
              for (let c = barStart + 1; c < barEnd; c++) {
                if (isEmptyA[c] !== barSide) { validBar = false; break; }
              }
            }
            if (!validBar) continue;

            const revBarStart = n - barEnd; // suffix [barEnd, n) == reversed-prefix [0, n-barEnd)
            const suffixCounts = suffixDP[revBarStart];
            if (suffixCounts.size === 0) continue;

            const minPrefixCount = Math.min(...prefixDP[barStart].keys());
            const minSuffixCount = Math.min(...suffixCounts.keys());
            const j = minPrefixCount + minSuffixCount;
            if (j < 1) continue;
            const need = k - j;
            if (need < 1) continue;

            const barCells = [];
            for (let c = barStart; c < barEnd; c++) {
              barCells.push(isEmptyA[c] ? lineA[c] : lineB[c]);
            }

            const prefixBoxOffsets = this._reconstructPrefixBoxes(prefixDP, barStart, minPrefixCount);
            const revSuffixBoxOffsets = this._reconstructPrefixBoxes(suffixDP, revBarStart, minSuffixCount);
            // A box at reversed offset r covers reversed positions r, r+1
            // -- i.e. original positions n-1-r and n-2-r -- so its
            // original (smaller-index) box-start is n-2-r.
            const suffixBoxOffsets = revSuffixBoxOffsets.map(r => n - 2 - r);
            const tileBoxStarts = [...prefixBoxOffsets, ...suffixBoxOffsets];

            const tiles = tileBoxStarts.map(boxStart => {
              const cells = [lineA[boxStart], lineB[boxStart], lineA[boxStart + 1], lineB[boxStart + 1]]
                .filter(isEmpty);
              const topRow = axis === 'row' ? u : boxStart;
              const leftCol = axis === 'row' ? boxStart : u;
              return { cells, topLeftIdx: topRow * n + leftCol };
            });

            facts.push({ axis, lineIdx: u, tiles, barCells, need });
          }
        }
      }
    }
    return facts;
  };

  p.hintTileBarTrapped = function () {
    const existingStars = [];
    for (let i = 0; i < this.n * this.n; i++) {
      if (this.vState(i) === CELL.STAR) existingStars.push(i);
    }

    const seen = new Map(); // "targets|bar cells" already claimed by an earlier fact
    // { axis, lineIdx, barLen, hint } per surviving fact -- one row-pair/
    // column-pair band can produce several valid bar/tile splits (see
    // _tileBarFactsImpl's barStart/barEnd search), which read as redundant
    // near-duplicate hints once shown together. Collected here so only the
    // widest bar per band gets kept, below.
    const candidates = [];
    for (const { axis, lineIdx, tiles, barCells, need } of this._tileBarFacts()) {
      const { prefix, suffix } = this._tileBarPrefixSuffix(barCells, existingStars);
      const baseMax = prefix[barCells.length];
      if (baseMax < need) continue; // shouldn't happen on a consistent board; guard anyway

      const barSet = new Set(barCells);
      // For each outside candidate, the contiguous [lo, hi] range of
      // barCells indices it touches (a candidate not on the bar can only
      // neighbor a contiguous run of it -- see _tileBarPrefixSuffix's
      // own comment above).
      const candidateRange = new Map();
      barCells.forEach((cell, i) => {
        for (const nb of this.getNeighbors(cell)) {
          if (this.vState(nb) === CELL.NONE && !barSet.has(nb)) {
            const r = candidateRange.get(nb);
            if (!r) candidateRange.set(nb, [i, i]);
            else {
              if (i < r[0]) r[0] = i;
              if (i > r[1]) r[1] = i;
            }
          }
        }
      });

      const targets = [...candidateRange.entries()]
        .filter(([, [lo, hi]]) => prefix[lo] + suffix[hi + 1] < need)
        .map(([cand]) => cand);
      if (targets.length === 0) continue;

      targets.sort((a, b) => a - b);
      const key = this._groupKey(targets) + '|' + this._groupKey(barCells);
      if (seen.has(key)) continue;
      seen.set(key, true);

      candidates.push({
        axis, lineIdx, barLen: barCells.length,
        hint: {
          boardIdx: undefined,
          description: `${tiles.length === 1 ? 'The outlined tile provides' : `The ${tiles.length} outlined tiles provide`} at most ${tiles.length} star${tiles.length === 1 ? '' : 's'} to ${this._describeLines(axis === 'row' ? 'Row' : 'Column', [lineIdx, lineIdx + 1])}, so the ${barCells.length === 1 ? 'highlighted cell' : `${barCells.length} highlighted cells`} must provide at least ${need} star${need === 1 ? '' : 's'}.`,
          // The bar's own cells, filled (board-agnostic, so on every
          // board). Never overlaps `targets`, which are all off the bar.
          highlights: barCells.map(idx => ({ idx, color: HINT_COLOR.SOURCE })),
          marks: targets.map(idx => ({ idx, color: HINT_COLOR.TARGET })),
          // Index 0 (blue), matching every other tile hint's single-
          // covering case -- hints display one at a time, so there's never
          // a second concurrent covering here needing a distinct color the
          // way _colorSlotsForTiles exists for (rule 3's combined case).
          tileOutlines: tiles.map(t => ({ topLeftIdx: t.topLeftIdx, color: TILE_OUTLINE_COLORS[0] })),
        },
      });
    }

    // Keep only the widest-bar candidate per (axis, lineIdx) band. A
    // narrower bar for the same band is a weaker version of the exact same
    // argument (fewer blue cells forced to carry the same or a smaller
    // "at least" count), so once the widest one is shown the rest add
    // nothing -- they were reading as near-duplicate hints on the same
    // board state.
    const bestByBand = new Map();
    for (const c of candidates) {
      const bandKey = `${c.axis}|${c.lineIdx}`;
      const existing = bestByBand.get(bandKey);
      if (!existing || c.barLen > existing.barLen) bestByBand.set(bandKey, c);
    }
    const hints = [...bestByBand.values()].map(c => c.hint);

    if (hints.length === 0) return null;
    hints.sort((a, b) => a.marks[0].idx - b.marks[0].idx);
    return hints;
  };
}
