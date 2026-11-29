import { CELL, HINT_COLOR, HINT_SOURCE_VARIANTS } from './constants.js';

// 2★+ rules matching rows or columns against regions by how many stars each
// still needs, on one board or across boards. Part of the 2★+ rule family; see
// solver-rules-multi.js, which applies this and holds the rule list.
export function applyMultiStarSyncRules(PuzzleSolver) {
  const p = PuzzleSolver.prototype;

  // --- 2★/3★-generalized row/col <-> region sync ---
  // These mirror _hintUnitsCoveredByRegions / _hintRegionsTrappedInUnits (in
  // solver-rules-single.js), but work off each region's remaining star COUNT (via
  // getRegionsNeedingStars) rather than just whether it has any star at all, so they
  // stay correct when a region or row/col can hold more than one star.

  // A region<->line sync deduction's SIZE is max(lines in the window, regions
  // it matches), and that size -- not the line count alone -- sets its tier
  // (hintUnitRegionSyncMulti / _hintMultiRegionSyncRange). With more than one
  // star per unit the two sides decouple: 2 columns can need 4 stars that 3
  // regions supply, and juggling 3 regions is as much work as 3 lines.
  // sizeRange = [lo, hi) (hi may be Infinity); undefined = no limit.
  p._syncSizeInRange = function (lines, regions, sizeRange) {
    if (!sizeRange) return true;
    const size = Math.max(lines, regions);
    return size >= sizeRange[0] && size < sizeRange[1];
  };

  // Case (a): if the regions touching N adjacent rows/cols need, in total, exactly as
  // many stars as those rows/cols still need, then all of those regions' remaining
  // stars must land inside the window — so the rest of those regions must be dots.
  // `needingRegs`/`cellToRegionMap` are precomputed once per board by the
  // caller (they only depend on bIdx, not on unitCombo) rather than
  // recomputed on every window this is checked against.
  //
  // `sizeRange` ([lo, hi), hi may be Infinity) limits which deductions this
  // reports, by SIZE = max(lines in the window, regions it matches) -- see
  // _syncSizeInRange. Omitted = no limit (the disjoint-window callers).
  p._hintMultiUnitsCoveredByRegions = function (unitCombo, bIdx, axis, needingRegs, cellToRegionMap, sizeRange) {
    const windowIndices = unitCombo.flat();
    const windowSet = new Set(windowIndices);

    const starsInWindow = windowIndices.filter(i => this.vState(i) === CELL.STAR).length;
    const requiredCount = unitCombo.length * this.starsPerGroup - starsInWindow;
    if (requiredCount <= 0) return null;

    const availInUnits = windowIndices.filter(i => this.vState(i) === CELL.NONE);
    if (availInUnits.length === 0) return null;

    const touchingLabels = new Set(availInUnits.map(idx => cellToRegionMap[idx]).filter(Boolean));
    const touchingRegs = needingRegs.filter(({ region }) => touchingLabels.has(region.label));

    const totalTouchingNeeded = touchingRegs.reduce((sum, { remaining }) => sum + remaining, 0);
    if (touchingRegs.length === 0 || totalTouchingNeeded !== requiredCount) return null;
    if (!this._syncSizeInRange(unitCombo.length, touchingRegs.length, sizeRange)) return null;

    const regUnion = new Set(touchingRegs.flatMap(({ region }) => region.indices));
    const targets = Array.from(regUnion)
      .filter(idx => !windowSet.has(idx) && this.vState(idx) === CELL.NONE);

    if (targets.length === 0) return null;

    // Same wording as the 1★ _hintUnitsCoveredByRegions, plus "remaining"
    // since a region/line can already hold some of its stars here.
    const N = unitCombo.length;
    const lineText = this._describeLines(axis, unitCombo.map(u => axis === "Row" ? Math.floor(u[0] / this.n) : u[0] % this.n));
    const regWord = touchingRegs.length === 1 ? 'region' : 'regions';
    const description = N === 1
      ? `All remaining stars for the outlined ${regWord} must be in ${lineText}.`
      : `All remaining stars for the outlined ${regWord} must be in ${lineText}.`;

    return {
      boardIdx: bIdx,
      description,
      // The window's own empty cells -- each one already known (by
      // construction, see touchingLabels above) to belong to one of the
      // outlined regions below. Filled in addition to the outline since the
      // outlined regions can extend well beyond the window; this pins down
      // exactly which part of them is the row/column-relevant part.
      highlights: availInUnits.map(idx => ({ idx, color: HINT_COLOR.SOURCE })),
      marks: targets.map(idx => ({ idx, color: HINT_COLOR.TARGET })),
      // Outline the touching regions' own full shape instead of filling
      // them -- all on this same bIdx by construction. See
      // _buildRegionOutlineSvg.
      regionOutlines: [{ indices: touchingRegs.flatMap(({ region }) => region.indices), color: 'blue', boardIdx: bIdx }],
    };
  };

  // Case (b): if the regions entirely confined to N adjacent rows/cols need, in total,
  // exactly as many stars as those rows/cols still need, then those rows/cols' entire
  // remaining quota must come from those regions — so the rest of the window (outside
  // those regions) must be dots.
  // `needingRegs` is precomputed once per board by the caller (see
  // _hintMultiUnitsCoveredByRegions above).
  p._hintMultiRegionsTrappedInUnits = function (windowIndices, bIdx, axis, needingRegs, sizeRange) {
    const windowSet = new Set(windowIndices.flat());
    const allIndices = windowIndices.flat();

    const starsInWindow = allIndices.filter(i => this.vState(i) === CELL.STAR).length;
    const requiredCount = windowIndices.length * this.starsPerGroup - starsInWindow;
    if (requiredCount <= 0) return null;

    const pinnedRegs = needingRegs.filter(({ region }) => {
      const regAvail = region.indices.filter(i => this.vState(i) === CELL.NONE);
      return regAvail.length > 0 && regAvail.every(idx => windowSet.has(idx));
    });

    const totalPinnedNeeded = pinnedRegs.reduce((sum, { remaining }) => sum + remaining, 0);
    if (pinnedRegs.length === 0 || totalPinnedNeeded !== requiredCount) return null;
    if (!this._syncSizeInRange(windowIndices.length, pinnedRegs.length, sizeRange)) return null;

    const regUnion = new Set(pinnedRegs.flatMap(({ region }) => region.indices));
    const targets = allIndices.filter(idx =>
      this.vState(idx) === CELL.NONE && !regUnion.has(idx)
    );

    if (targets.length === 0) return null;

    // Same wording/fill as the 1★ _hintRegionsTrappedInUnits, plus
    // "remaining" since a region/line can already hold some of its stars.
    const N = windowIndices.length;
    const lineText = this._describeLines(axis, windowIndices.map(u => axis === "Row" ? Math.floor(u[0] / this.n) : u[0] % this.n));
    const regWord = pinnedRegs.length === 1 ? 'region' : 'regions';
    const description = N === 1
      ? `All remaining stars for ${lineText} must be in the outlined ${regWord}.`
      : `All remaining stars for ${lineText} must be in the outlined ${regWord}.`;

    return {
      boardIdx: bIdx,
      description,
      // The pinned regions' own empty cells -- all inside the window by
      // construction (the subset side gets its empty cells filled).
      highlights: pinnedRegs
        .flatMap(({ region }) => region.indices.filter(i => this.vState(i) === CELL.NONE))
        .map(idx => ({ idx, color: HINT_COLOR.SOURCE })),
      marks: targets.map(idx => ({ idx, color: HINT_COLOR.TARGET })),
      // Prototype: outline the pinned regions instead of filling their
      // cells -- all on this same bIdx by construction. See
      // _buildRegionOutlineSvg.
      regionOutlines: [{ indices: pinnedRegs.flatMap(({ region }) => region.indices), color: 'blue', boardIdx: bIdx }],
    };
  };

  // Find all 2★/3★-generalized sync hints for a window of N adjacent rows/cols.
  p._hintMultiWindowRegionSyncAll = function (N, axis, sizeRange) {
    const n = this.n;
    const axisIndices = this.axisIndices[axis];

    // Skip any window containing an already-solved unit, anywhere in it --
    // not just at the ends. A window like [A, B(solved), C] isn't a genuine
    // 3-contiguous-column relationship at all: B contributes nothing, so
    // the real deduction (if any) is actually a DISJOINT 2-column
    // relationship between A and C -- exactly what the disjoint sibling
    // rules (hintDisjointUnitRegionSyncMulti et al.) exist to catch. Keeping
    // a solved unit in the middle would attribute that deduction to the
    // wrong rule/tier (a contiguous N-window instead of a disjoint N-1
    // one), even though the arithmetic still happens to check out.
    //
    // Tradeoff (2026-10-02, user's call): the disjoint rules don't (yet)
    // reach every case this contiguous-with-a-gap path used to -- a 14x14/
    // 2★ Expert-tier corpus regression found 14 puzzles that move tier
    // under this stricter filter (8 Expert -> Grandmaster, 6 Expert ->
    // UNSOLVED by this specific rule, though still solvable overall via a
    // harder one). Accepted in favor of correct rule attribution over
    // squeezing maximum solve power out of this one rule.
    const isSolved = unitIndices =>
      unitIndices.filter(i => this.vState(i) === CELL.STAR).length >= this.starsPerGroup;

    const windows = [];
    for (let startU = 0; startU + N <= n; startU++) {
      const window = Array.from({ length: N }, (_, i) => axisIndices[startU + i]);
      if (window.some(isSolved)) continue;
      windows.push(window);
    }

    const candidates = [];
    for (const bIdx of this.boardIndices) {
      const needingRegs = this.getRegionsNeedingStars(bIdx);
      const cellToRegionMap = this.buildCellToRegionMap(bIdx);
      for (const windowIndices of windows) {
        const trapped = this._hintMultiRegionsTrappedInUnits(windowIndices, bIdx, axis, needingRegs, sizeRange);
        if (trapped) candidates.push(trapped);

        const covered = this._hintMultiUnitsCoveredByRegions(windowIndices, bIdx, axis, needingRegs, cellToRegionMap, sizeRange);
        if (covered) candidates.push(covered);
      }
    }
    return candidates;
  };

  // Rule (2★/3★): region<->line sync deductions of SIZE N (see
  // _syncSizeInRange): N adjacent rows/columns against the regions they touch
  // or pin, accounting for units and regions that can hold more than 1 star.
  // Windows narrower than N count too, when they match N or more regions.
  p.hintUnitRegionSyncMulti = function (N) {
    return this._hintMultiRegionSyncRange(N, N + 1);
  };

  // The disjoint (non-adjacent) generalization of hintUnitRegionSyncMulti(2):
  // any 2 starless rows or 2 starless columns, not just adjacent ones, checked
  // against the regions trapped in or covering them via the same
  // _hintMultiRegionsTrappedInUnits/_hintMultiUnitsCoveredByRegions helpers
  // the adjacent-window version uses.
  p.hintDisjointUnitRegionSyncMulti = function (N) {
    const candidates = [];
    // needingRegs/cellToRegionMap only depend on bIdx, not on axis or combo,
    // so compute them once per board here rather than on every combo below.
    const perBoard = this.boardIndices.map(bIdx => ({
      needingRegs: this.getRegionsNeedingStars(bIdx),
      cellToRegionMap: this.buildCellToRegionMap(bIdx),
    }));
    // Finds combinations of N rows or columns that are not necessarily adjacent
    for (const axis of ["Row", "Column"]) {
      const axisIndices = this.axisIndices[axis];
      const starlessUnitIndices = Array.from({length: this.n}, (_, i) => i)
        .filter(u => !axisIndices[u].some(i => this.vState(i) === CELL.STAR));

      for (const combo of this.getCombinations(starlessUnitIndices, N)) {
        const unitCombo = combo.map(u => axisIndices[u]);
        for (const bIdx of this.boardIndices) {
          const { needingRegs, cellToRegionMap } = perBoard[bIdx];
          const trapped = this._hintMultiRegionsTrappedInUnits(unitCombo, bIdx, axis, needingRegs);
          if (trapped) candidates.push(trapped);
          const covered = this._hintMultiUnitsCoveredByRegions(unitCombo, bIdx, axis, needingRegs, cellToRegionMap);
          if (covered) candidates.push(covered);
        }
      }
    }
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => (a.highlights[0]?.idx ?? 0) - (b.highlights[0]?.idx ?? 0));
    return candidates;
  };

  // Generalizes hintCrossBoardRegionPinned (1★-only, solver-rules-single.js)
  // to any starsPerGroup. The 1★ version matches exactly N regions (each
  // implicitly needing exactly 1 star, since 1★ regions always need 1)
  // whose available cells all fall in the same N adjacent rows/cols --
  // which for 1★ automatically fills that window's entire quota (N rows x
  // 1 star/row = N). Once a region can need more than one star, "N regions
  // confined to N rows" no longer implies "these regions supply the
  // window's entire quota" (a window of N rows needs N * starsPerGroup
  // stars, not N) -- see _hintMultiRegionsTrappedInUnits's requiredCount
  // for the same distinction. So this pools every trapped region (any
  // board) in the window and compares their summed remaining need to the
  // window's actual requiredCount, not to N. Genuinely cross-board only:
  // an all-same-board trapped set would already have been caught earlier
  // (Medium/Hard) by hintUnitRegionSyncMulti(2/3)'s "trapped" case
  // (_hintMultiRegionsTrappedInUnits's own per-board version), so this
  // requires the trapped set to span at least 2 distinct boards. Requires
  // the trapped regions' open cells to be pairwise disjoint: since boards
  // share one physical grid, a region on board A and a region on board B
  // can include the same cell, and summing "remaining" across overlapping
  // regions would overcount how many distinct stars are actually still
  // needed. Reuses formatCrossBoardHint for consistent hint rendering
  // (including its per-region board coloring).
  p.hintCrossBoardRegionPinnedMulti = function (N, axis = "Row") {
    const n = this.n;
    const axisIndices = this.axisIndices[axis];
    const needing = this.boardIndices.flatMap(bIdx => this.getRegionsNeedingStars(bIdx));

    const candidates = [];
    for (let startU = 0; startU <= n - N; startU++) {
      const windowIndices = Array.from({ length: N }, (_, i) => axisIndices[startU + i]);
      const windowSet = new Set(windowIndices.flat());
      const allIndices = windowIndices.flat();

      const starsInWindow = allIndices.filter(i => this.vState(i) === CELL.STAR).length;
      const requiredCount = N * this.starsPerGroup - starsInWindow;
      if (requiredCount <= 0) continue;

      const trapped = needing.filter(({ region }) => {
        const regAvail = region.indices.filter(i => this.vState(i) === CELL.NONE);
        return regAvail.length > 0 && regAvail.every(idx => windowSet.has(idx));
      });
      if (trapped.length === 0) continue;

      const boardsTouched = new Set(trapped.map(e => e.region.boardIdx));
      if (boardsTouched.size < 2) continue; // same-board only: already covered elsewhere

      const idxSets = trapped.map(e => new Set(e.region.indices));
      if (!this._areDisjoint(idxSets)) continue;

      const totalTrappedNeeded = trapped.reduce((sum, e) => sum + e.remaining, 0);
      if (totalTrappedNeeded !== requiredCount) continue;

      const regUnion = new Set(trapped.flatMap(e => Array.from(e.region.indices)));
      const targets = allIndices.filter(idx => this.vState(idx) === CELL.NONE && !regUnion.has(idx));
      if (targets.length === 0) continue;

      const uList = Array.from({ length: N }, (_, i) => startU + i);

      // Match formatCrossBoardHint's expected combo entry shape.
      const comboForFormat = trapped.map(e => ({
        availableIdxs: e.region.indices.filter(i => this.vState(i) === CELL.NONE),
        original: e.region
      }));
      candidates.push({ combo: comboForFormat, targets, uList });
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => (a.targets[0] ?? 0) - (b.targets[0] ?? 0));
    return candidates.map(({ combo, targets, uList }) => this.formatCrossBoardHint(combo, targets, axis, uList));
  };

  // -- Cross-board partial overlap (2★+) --------------------------------------
  //
  // Multi-star generalization of hintPartialOverlap (solver-rules-single.js,
  // 1★ only). Two regions on different boards, each still needing its full
  // starsPerGroup quota (no star placed in either yet), that share almost
  // all their cells: shared = cells common to both regions' shapes,
  // onlyA/onlyB = each region's own leftover cells. Both regions obey the
  // same equation against the SAME shared cells -- stars(shared) +
  // stars(onlyA) = starsPerGroup = stars(shared) + stars(onlyB) -- so
  // stars(shared) cancels out and stars(onlyA) always equals stars(onlyB),
  // regardless of what starsPerGroup actually is.
  //
  // If every onlyA cell is ADJACENT to every onlyB cell, any star in onlyA
  // would touch a star in onlyB and vice versa -- so onlyA and onlyB can't
  // both hold a star simultaneously, and since their counts are forced
  // equal, the only value that works is 0 for both. Every onlyA/onlyB cell
  // must be a dot.
  //
  // Needs ADJACENCY specifically, not the broader "sees" (same row/column/
  // adjacent) the 1★ version uses: for 1★, two cells in the same row
  // already can't both be stars (a row only ever holds 1), but once
  // starsPerGroup > 1 that's no longer true -- only physical touching is
  // still an unconditional "can't both be stars" fact.
  //
  // Requires >= 2 shared cells AND both onlyA and onlyB non-empty:
  // - < 2 shared cells: matches hintPartialOverlap's own guard -- with
  //   only 1 shared cell, "the star is in the shared cells" is just a
  //   roundabout way of saying "the star is in this one cell".
  // - onlyA or onlyB empty: one region's cells would be a strict subset of
  //   the other's, and the deduction that follows (the containing region's
  //   extra cells must be dots) is real but a DIFFERENT, simpler argument
  //   (no adjacency involved at all) -- not this rule's job to claim
  //   credit for via a vacuously-true "every pair adjacent" check over an
  //   empty side.
  p.hintCrossBoardPartialOverlapMulti = function () {
    const candidates = [];
    const numBoards = this.game.regions.length;

    for (let boardA = 0; boardA < numBoards; boardA++) {
      for (let boardB = boardA + 1; boardB < numBoards; boardB++) {
        const boardARegions = this.getUnsolvedRegions(boardA);
        const boardBRegions = this.getUnsolvedRegions(boardB);

        for (const regA of boardARegions) {
          const setA = new Set(regA.indices.filter(i => this.vState(i) === CELL.NONE));
          if (setA.size === 0) continue;
          for (const regB of boardBRegions) {
            const setB = new Set(regB.indices.filter(i => this.vState(i) === CELL.NONE));
            if (setB.size === 0) continue;

            const shared = [...setA].filter(i => setB.has(i));
            if (shared.length < 2) continue;
            const onlyA = [...setA].filter(i => !setB.has(i));
            const onlyB = [...setB].filter(i => !setA.has(i));
            if (onlyA.length === 0 || onlyB.length === 0) continue;

            const allAdjacent = onlyA.every(a => onlyB.every(b => this._cellsAdjacent(a, b)));
            if (!allAdjacent) continue;

            const disjoint = [...onlyA, ...onlyB];
            const targets = disjoint.filter(i => this.vState(i) === CELL.NONE);
            if (targets.length === 0) continue;

            candidates.push({ shared, onlyA, onlyB, boardA, boardB, regA, regB });
          }
        }
      }
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => (a.onlyA[0] ?? 0) - (b.onlyA[0] ?? 0));
    return candidates.map(({ regA, regB, shared, onlyA, onlyB, boardA, boardB }) => ({
      boardIdx: undefined,
      description: `Partial overlap: The 2 outlined regions mostly overlap, and their non-overlapping cells all touch one another.`,
      // The overlap's empty cells, shaded on both boards -- same treatment
      // as the 1★ hintPartialOverlap.
      highlights: shared.map(idx => ({ idx, color: HINT_SOURCE_VARIANTS[2], boards: [boardA, boardB] })),
      marks: [
        ...onlyA.filter(i => this.vState(i) === CELL.NONE).map(i => ({ idx: i, color: HINT_COLOR.TARGET, boards: [boardA] })),
        ...onlyB.filter(i => this.vState(i) === CELL.NONE).map(i => ({ idx: i, color: HINT_COLOR.TARGET, boards: [boardB] })),
      ],
      // Prototype: outline each region's full shape on its own board --
      // see hintPartialOverlap's identical comment (solver-rules-single.js).
      regionOutlines: [
        { indices: regA.indices, color: 'blue', boardIdx: boardA },
        { indices: regB.indices, color: 'brown', boardIdx: boardB },
      ],
    }));
  };

  // Sync deductions whose size (see _syncSizeInRange) is lo <= size < hi
  // (hi=Infinity -> unbounded). 4-5 is Hard (unitRegionSyncMulti4To5); 6 or
  // more is Expert (unitRegionSyncMulti6Plus). Windows of every width below hi
  // are tried, since a narrow window matching many regions has a large size.
  p._hintMultiRegionSyncRange = function (lo, hi) {
    const candidates = [];
    for (let n = 1; n < Math.min(hi, this.n); n++) {
      for (const axis of ["Row", "Column"]) {
        candidates.push(...this._hintMultiWindowRegionSyncAll(n, axis, [lo, hi]));
      }
    }
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => (a.highlights[0]?.idx ?? 0) - (b.highlights[0]?.idx ?? 0));
    return candidates;
  };
}
