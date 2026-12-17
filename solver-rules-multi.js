import { CELL, HINT_COLOR } from './constants.js';
import { mirrorMaps } from './geometry.js';
import { applyMultiStarLineRules } from './solver-rules-multi-lines.js';
import { applyMultiStarSyncRules } from './solver-rules-multi-sync.js';
import { applyMultiStarTileRules } from './solver-rules-multi-tiles.js';

// 2★+ rule implementations: everything written against an arbitrary
// this.starsPerGroup rather than assuming exactly 1 star per
// row/column/region. Used identically for 2★, 3★, and 4★+ puzzles via
// _getMultiStarRuleList(). See solver-rules-single.js for the 1★-only
// rules they generalize, and solver-rules-common.js for the rules shared
// verbatim by both families.
//
// The larger groups of rules live in solver-rules-multi-lines.js, -sync.js and
// -tiles.js. Symmetry, lookahead and the rule list are here.
export function applyMultiStarRules(PuzzleSolver) {
  const p = PuzzleSolver.prototype;

  applyMultiStarLineRules(PuzzleSolver);
  applyMultiStarSyncRules(PuzzleSolver);
  applyMultiStarTileRules(PuzzleSolver);

  // Generalizes hintSymmetryDeduction (1★-only, solver-rules-single.js) to
  // any starsPerGroup. For 1★, i and its symmetric counterpart sharing any
  // unit (row/column/region) is ALWAYS a contradiction if both were stars
  // (every unit's quota is 1). For k★, sharing a unit is only a
  // contradiction if that specific unit's remaining need is <= 1 -- if
  // it's still >= 2, both i and its counterpart can perfectly well be
  // stars in the same unit. _cellsIncompatible below captures exactly
  // that (plus the always-true adjacency case); both the "can't be a
  // star" checks and the parity check's "mutual visibility" argument are
  // rebuilt on top of it. (The fill half, hintSymmetryFill, has no such
  // issue -- copying a known star/dot to its mirror doesn't depend on
  // quota -- so it's reused unchanged; see _getMultiStarRuleList.)
  p._cellsIncompatible = function (a, b) {
    if (this._cellsAdjacent(a, b)) return true;
    const needed = (this.vState(a) === CELL.STAR ? 0 : 1) + (this.vState(b) === CELL.STAR ? 0 : 1);
    const unitsB = new Set(this._unitsByCell[b]);
    for (const unit of this._unitsByCell[a]) {
      if (!unitsB.has(unit)) continue;
      const stars = unit.indices.filter(i => this.vState(i) === CELL.STAR).length;
      if (this.starsPerGroup - stars < needed) return true;
    }
    return false;
  };

  p.hintSymmetryDeductionMulti = function () {
    const n = this.n;
    const { rot180, mainDiag, antiDiag } = mirrorMaps(n);
    const results = [];

    const trySeesOwnMirror = (mirrorFn, description) => {
      const marks = [];
      for (let i = 0; i < n * n; i++) {
        if (this.vState(i) !== CELL.NONE) continue;
        const mirror = mirrorFn(i);
        if (mirror === i) continue;
        if (this._cellsIncompatible(i, mirror)) marks.push({ idx: i, color: HINT_COLOR.TARGET });
      }
      if (marks.length > 0) results.push({ description, highlights: [], marks, boardIdx: undefined });
    };

    if (this.internalRotation180 || this.crossboardRotation180) {
      // Just states the solution's symmetry, whether internal or cross-board
      // -- same as the 1★ hintSymmetryDeduction.
      const description = `The solution has 180° rotational symmetry. A cell that touches its own rotation — or shares a row, column, or region with no room for both — cannot hold a star.`;
      trySeesOwnMirror(rot180, description);
    }

    if (this.isMainDiagonalSymmetric) {
      const description = `The solution is symmetric across the main diagonal (↘). A cell that touches its own reflection — or shares a row, column, or region with no room for both — cannot hold a star.`;
      trySeesOwnMirror(mainDiag, description);
    }

    if (this.isAntiDiagonalSymmetric) {
      const description = `The solution is symmetric across the anti-diagonal (↙). A cell that touches its own reflection — or shares a row, column, or region with no room for both — cannot hold a star.`;
      trySeesOwnMirror(antiDiag, description);
    }

    // Diagonal parity, generalized: for 1★ the total star count is fixed
    // at n (one per row), so the diagonal's own star count must share n's
    // parity. For k★ the fixed total is n * starsPerGroup. And "all
    // empties mutually see each other" no longer means "at most 1 could
    // be a star" for k★ -- it only does when every pair is pairwise
    // incompatible (_cellsIncompatible), which is what's checked below
    // instead of plain adjacency-or-shared-region.
    const totalStars = n * this.starsPerGroup;
    const tryDiagParity = (diagIndices, diagName) => {
      const parity = totalStars % 2 === 0 ? 'even' : 'odd';
      const reason = `The solution is symmetric across the ${diagName}`;

      const diagStars = diagIndices.filter(i => this.vState(i) === CELL.STAR).length;
      const diagEmpties = diagIndices.filter(i => this.vState(i) === CELL.NONE);

      if (diagEmpties.length === 1) {
        const needStar = (diagStars % 2) !== (totalStars % 2);
        const idx = diagEmpties[0];
        const color = needStar ? HINT_COLOR.TARGET_STAR : HINT_COLOR.TARGET;
        results.push({
          description: `${reason}, so it needs an ${parity} number of stars — this cell ${needStar ? 'is a star' : 'cannot hold a star'}.`,
          highlights: diagIndices.filter(i => this.vState(i) === CELL.STAR)
            .map(i => ({ idx: i, color: HINT_COLOR.SOURCE })),
          marks: [{ idx, color }],
          boardIdx: undefined
        });
      } else if (diagEmpties.length >= 2) {
        if ((diagStars % 2) !== (totalStars % 2)) return;
        const allIncompatible = diagEmpties.every((a, ai) => diagEmpties.every((b, bi) =>
          ai === bi || this._cellsIncompatible(a, b)
        ));
        if (!allIncompatible) return;
        results.push({
          description: `${reason}, so it needs an ${parity} number of stars — no other cell on it can hold a star.`,
          highlights: diagIndices.filter(i => this.vState(i) === CELL.STAR)
            .map(i => ({ idx: i, color: HINT_COLOR.SOURCE })),
          marks: diagEmpties.map(i => ({ idx: i, color: HINT_COLOR.TARGET })),
          boardIdx: undefined
        });
      }
    };

    if (this.isMainDiagonalSymmetric) {
      tryDiagParity(Array.from({ length: n }, (_, k) => k * n + k), 'main diagonal (↘)');
    }
    if (this.isAntiDiagonalSymmetric) {
      tryDiagParity(Array.from({ length: n }, (_, k) => k * n + (n - 1 - k)), 'anti-diagonal (↙)');
    }

    return results.length > 0 ? results : null;
  };

  // -- Lookahead-dots (2★+, restored from pre-experiment) ---------------------
  //
  // The multi-star analogue of the 1★ lookahead rules in
  // solver-rules-single.js. The key difference: placing a single
  // speculative star in a 2★+ puzzle does NOT, by itself, fill an entire
  // row/column/region -- it only completes a unit that already held
  // (starsPerGroup - 1) stars. So "the dots implied by that star" means
  // adjacency dots (always), plus unit-solved dots for any unit the
  // placement happens to complete. Python port: rules_multi_star.py's
  // _rule_lookahead_dots_impl.
  // Shared implementation for hintLookaheadDotsSingleBoard/hintLookaheadDots:
  // speculatively place one star, add only the dots it directly implies, and
  // check for a broken unit. singleBoard=true checks each board in turn,
  // restricting region completion (and the resulting hint) to that one
  // board's viewpoint; singleBoard=false checks region completion across
  // every board the test cell belongs to at once, catching contradictions
  // that only surface by combining information from multiple boards.
  p._hintLookaheadDotsImpl = function (singleBoard) {
    const candidates = [];

    const emptyIndices = this.game.state
      .flatMap((val, idx) => this.vState(idx) === CELL.NONE ? [idx] : []);

    const boardScopes = singleBoard
      ? this.boardIndices
      : [null];

    for (const testIdx of emptyIndices) {
      for (const bIdx of boardScopes) {
        if (singleBoard) {
          const boardReg = this._getRegionsContaining(testIdx).find(r => r.boardIdx === bIdx);
          if (!boardReg) continue;
          // Skip if this board's region has already reached quota (it's solved).
          const existingRegStars = boardReg.indices.filter(i => this.vState(i) === CELL.STAR).length;
          if (existingRegStars >= this.starsPerGroup) continue;
        }

        const sandboxState = this._buildSpeculativeState(testIdx);
        this._applyStarPlacementDots(sandboxState, testIdx, bIdx);

        const brokenUnits = singleBoard
          ? this._findAllBrokenUnits(sandboxState, bIdx)
          : this._findAllBrokenUnits(sandboxState);
        for (const broken of brokenUnits) {
          candidates.push(singleBoard ? { testIdx, broken, boardIdx: bIdx } : { testIdx, broken });
        }
      }
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => a.testIdx - b.testIdx);
    // The single-board (Expert) version's contradiction is usually simple
    // enough to spot by eye (the blue cells just run out of room). The
    // cross-board (Grandmaster) version's contradiction is subtler -- it
    // only shows up once you also account for every OTHER row, column, and
    // region's own remaining capacity (often one on the other board), which
    // is why it's worth spelling out explicitly here.
    const description = singleBoard
      ? `The outlined cells could no longer hold their remaining stars if a star is placed at the marked cell.`
      : `The outlined cells could no longer hold their remaining stars if a star is placed at the marked cell — that would break another row, column, or region's star limit.`;
    // The cross-board version also says which boards the player needs to
    // look at, when it's more than one -- same as the 1★ hintLookaheadHalf.
    const sandboxForBoards = testIdx => boards => {
      const state = this._buildSpeculativeState(testIdx);
      this._applyStarPlacementDots(state, testIdx, boards);
      return state;
    };
    return candidates.map(({ testIdx, broken, boardIdx }) => {
      const needed = singleBoard || broken.type === 'adjacency'
        ? null
        : this._boardsNeededForBreak(broken, sandboxForBoards(testIdx));
      return {
        boardIdx: singleBoard
          ? boardIdx
          : (needed && needed.length > 1 ? undefined : (broken.type === 'region' ? broken.boardIdx : undefined)),
        description: broken.type === 'adjacency'
          ? `Placing a star at the marked cell would force two stars to touch.`
          : description + (singleBoard ? '' : this._boardsNeededNoteFor(broken, needed)),
        highlights: [],
        marks: [{ idx: testIdx, color: HINT_COLOR.TARGET }],
        // Same treatment as hintLookaheadHalf's identical broken-unit outline.
        regionOutlines: this._outlineEntriesFor(broken, 'blue'),
      };
    });
  };

  p.hintLookaheadDotsSingleBoard = function () {
    return this._hintLookaheadDotsImpl(true);
  };

  // Rule (2★+): same speculative single-star placement as hintLookaheadDotsSingleBoard,
  // but region completion is checked across EVERY board the test cell belongs to, so
  // contradictions that only surface when combining region information from multiple
  // boards are also caught.
  p.hintLookaheadDots = function () {
    return this._hintLookaheadDotsImpl(false);
  };

  // --- Rule list for starsPerGroup >= 2 ---
  //
  // Used identically for 2★, 3★, and 4★+ puzzles.
  //
  // multi-star-rules-experiment branch: deliberately stripped down to
  // re-derive the tier structure from first principles, then selectively
  // restored by explicit request as testing progressed -- see
  // rules_multi_star.py's module docstring (the Python mirror of this file)
  // for the fuller history of what was removed/restored and why.
  // There is no multi-stage lookahead for 2★+ (removed 2026-10-18, see the
  // comment near the end of the rule list below); fromSolution is the final
  // fallback past the Grandmaster rules.
  // `git show gh-pages:solver-rules-multi.js` has the pre-experiment
  // version if this doesn't pan out.
  p._getMultiStarRuleList = function () {
    return [
      // Error validation
      { key: 'checkForErrors',                 fn: () => this.hintCheckForErrors() },
      { key: 'alreadySolved',                  fn: () => this.hintAlreadySolved() },
      // Beginner
      { key: 'onlyEmpty',                      fn: () => this.hintOnlyEmpty() },
      { key: 'excludeAdjacency',               fn: () => this.hintExcludeAdjacency() },
      { key: 'excludeSolvedUnit',              fn: () => this.hintExcludeSolvedUnit() },
      // Region tiles (see "Region tiles on their own"): the tile-shaped version
      // of the next rule(s), tried first at the same tier and score.
      { key: 'regionTileStar',                 fn: () => this.hintRegionTileStar() },
      { key: 'lineTileStar',                   fn: () => this.hintLineTileStar() },
      { key: 'unitPlacementForcedWeakAll',     fn: () => this.hintUnitPlacementForced('weak', 'all_stars') },
      { key: 'unitPlacementForcedWeakAny',     fn: () => this.hintUnitPlacementForced('weak', 'any_star') },
      // 'dots' covers both inside-the-unit and outside-the-unit forced dots --
      // see hintUnitPlacementForced's comment for the unified reasoning.
      { key: 'regionTileDots',                 fn: () => this.hintRegionTileDots() },
      { key: 'lineTileDots',                   fn: () => this.hintLineTileDots() },
      { key: 'unitPlacementForcedWeakDots',    fn: () => this.hintUnitPlacementForced('weak', 'dots') },
      // Moved here from Medium (multi-star-rules-experiment).
      { key: 'unitRegionSyncMulti1',           fn: () => this.hintUnitRegionSyncMulti(1) },
      // Medium
      { key: 'unitRegionSyncMulti2',           fn: () => this.hintUnitRegionSyncMulti(2) },
      // Reused directly from applySingleStarRules -- copying a known
      // star/dot to its symmetric counterpart doesn't depend on
      // starsPerGroup, so no multi-star variant is needed.
      { key: 'symmetryFillMulti',              fn: () => this.hintSymmetryFill() },
      // Region/line quota fill (see the section comment above
      // hintRegionLineQuotaFill). weak/intermediate/strong track one tier
      // above the matching unitPlacementForced level, since this rule needs
      // a placement-forced fact PLUS a cross-region quota argument on top.
      { key: 'regionLineQuotaFillWeak',        fn: () => this.hintRegionLineQuotaFill('weak') },
      // Region/line partition trap (see the section comment above
      // hintRegionLinePartitionTrapped) -- a sibling of regionLineQuotaFill
      // built on the same per-region completion tally, just reasoning
      // about the guaranteed-inside/outside-the-line counts on their own
      // instead of summing them across regions. Slotted at the same tier
      // as its regionLineQuotaFill counterpart, not one above, since it
      // doesn't need regionLineQuotaFill's extra cross-region subset-sum
      // step. The forced-star variant (see the section comment above
      // hintRegionLinePartitionForced) runs first at each tier, same as
      // unitPlacementForced's 'all_stars' running before 'any_star'/'dots'
      // -- confirming a star outright is a bigger win than excluding one.
      { key: 'regionLinePartitionForcedWeak',      fn: () => this.hintRegionLinePartitionForced('weak') },
      { key: 'regionLinePartitionTrappedWeak',     fn: () => this.hintRegionLinePartitionTrapped('weak') },
      // Region tiles from ONE board inside one row/column fill its quota
      // (see _regionTileLineFillHints) -- last in Medium. The cross-board
      // version is in Hard, after regionSubsetHard.
      { key: 'regionTileLineFill',             fn: () => this.hintRegionTileLineFill() },
      // Hard
      // Tiles rule 1 (see the "Tiles" section comment above hintTileSingleEmpty)
      // -- moved here from the start of Medium: a confirmed tile down to its
      // last empty cell is a simple, mechanical deduction, but still needs
      // spotting a tiling in the first place, which belongs a tier above the
      // plain unit/region reasoning that makes up Medium.
      { key: 'tileSingleEmpty',                fn: () => this.hintTileSingleEmpty() },
      // The 'intermediate' triple, reunited: this generation's own weak/
      // strong triples both stay together (all three of a level's
      // all/any/dots variants in the same tier), so intermediate's
      // all_stars variant belongs here with its any_star/dots siblings too
      // -- not a tier down in Medium, which it was splitting off from for
      // no documented reason. The real cost of this rule is the
      // enumeration itself (every valid completion, aware of every other
      // unit's remaining capacity on this board); once that's done,
      // reading off "always included" vs "always excluded" are equally
      // easy conclusions, so there's no basis for putting one a tier
      // below the other two.
      { key: 'unitPlacementForcedIntermediateAll',  fn: () => this.hintUnitPlacementForced('intermediate', 'all_stars') },
      { key: 'unitPlacementForcedIntermediateAny',  fn: () => this.hintUnitPlacementForced('intermediate', 'any_star') },
      { key: 'unitPlacementForcedIntermediateDots', fn: () => this.hintUnitPlacementForced('intermediate', 'dots') },
      { key: 'unitRegionSyncMulti3',           fn: () => this.hintUnitRegionSyncMulti(3) },
      { key: 'tileTwoEmptyDot',                fn: () => this.hintTileTwoEmptyDot() },
      // Region subset, by capacity: a region needing K stars sits inside a
      // region needing K stars (any K). See hintRegionSubsetHard in
      // solver-rules-common.js; the Expert version (pairs of regions) is below.
      { key: 'regionSubsetHard',               fn: () => this.hintRegionSubsetHard() },
      // Same as regionTileLineFill (Medium), but the K disjoint region tiles
      // may come from both boards' regions.
      { key: 'regionTileLineFillCross',        fn: () => this.hintRegionTileLineFillCross() },
      // Tile-quota-fill's K=1 special case: a single confirmed tile already
      // covers a unit's whole remaining need. See tileDisjointQuotaFill
      // (Expert) for K>1. Deliberately AFTER regionSubsetHard: when a tile is
      // a whole region's empties this is just that rule restated in tile
      // language, and the subset wording is the one a player would actually
      // notice.
      { key: 'tileQuotaFillSingle',            fn: () => this.hintTileQuotaFillSingle() },
      // A inside B where A needs FEWER stars: B \ A holds exactly the
      // difference, reasoned about like a synthetic region. See the section
      // comment above hintPartialSubset in solver-rules-common.js.
      { key: 'partialSubset',                  fn: () => this.hintPartialSubset() },
      { key: 'regionLineQuotaFillIntermediate', fn: () => this.hintRegionLineQuotaFill('intermediate') },
      { key: 'regionLinePartitionForcedIntermediate', fn: () => this.hintRegionLinePartitionForced('intermediate') },
      { key: 'regionLinePartitionTrappedIntermediate', fn: () => this.hintRegionLinePartitionTrapped('intermediate') },
      { key: 'unitRegionSyncMulti4To5',      fn: () => this._hintMultiRegionSyncRange(4, 6) },
      // Restored from pre-experiment (see the section comment above
      // hintUnitCompletionSatisfiesOtherUnit).
      { key: 'unitCompletionSatisfiesOtherUnitIntermediate', fn: () => this.hintUnitCompletionSatisfiesOtherUnit('intermediate') },
      // 2★+ generalization of tileSeesTooMuch -- see the section comment
      // above hintTileSeesTooMuchMulti. Toward the end of Hard: it needs
      // the same tile-spotting as tileSingleEmpty/tileTwoEmptyDot (start
      // of Hard) PLUS a per-candidate line-completion check on top.
      { key: 'tileSeesTooMuchMulti',           fn: () => this.hintTileSeesTooMuchMulti() },
      // Symmetry - requires insight but not hard to apply
      { key: 'symmetryDeductionMulti',         fn: () => this.hintSymmetryDeductionMulti() },
      // Expert
      // 6 or more adjacent rows/cols: the long-window tail of
      // unitRegionSyncMulti4To5 (Hard), easiest end of Expert.
      { key: 'unitRegionSyncMulti6Plus',      fn: () => this._hintMultiRegionSyncRange(6, Infinity) },
      // Cross-board N-regions-pin-N-rows/cols: generalizes the 1★-only
      // hintCrossBoardRegionPinned to any starsPerGroup. Always genuinely
      // cross-board (see hintCrossBoardRegionPinnedMulti's comment). The
      // 2-region case opens Expert; the 3-region case sits later (after
      // tilePairQuotaFill). The two swapped positions: 60ef66b had
      // promoted the 3-region case here, leaving the strictly simpler
      // 2-region case behind it. 1★'s matching order sits at the same
      // spots in its own list.
      { key: 'crossBoardPinnedMulti2Row',      fn: () => this.hintCrossBoardRegionPinnedMulti(2, "Row") },
      { key: 'crossBoardPinnedMulti2Col',      fn: () => this.hintCrossBoardRegionPinnedMulti(2, "Column") },
      // The full (cross-board) strong variants: a deduction here may
      // require combining BOTH boards' region layouts, unlike the
      // Medium/Hard intermediate variants above, which only ever need one
      // board's information at a time.
      { key: 'unitPlacementForcedStrongAll',   fn: () => this.hintUnitPlacementForced('strong', 'all_stars') },
      { key: 'unitPlacementForcedStrongAny',   fn: () => this.hintUnitPlacementForced('strong', 'any_star') },
      { key: 'unitPlacementForcedStrongDots',  fn: () => this.hintUnitPlacementForced('strong', 'dots') },
      // Tiles rule 4 (see the section comment above hintTileBarTrapped) --
      // needs a genuinely incomplete tiling (a band _confirmedTilesImpl
      // gives up on entirely) to have anything to say. Moved earlier in
      // Expert (was after tileDisjointQuotaFill) per a manual scoring
      // reorder -- matches Python's composite_scorer.py.
      { key: 'tileBarTrapped',                 fn: () => this.hintTileBarTrapped() },
      // 1★ counterpart (hintPartialOverlap, solver-rules-single.js) sits
      // early in Expert there too; see the section comment above
      // hintCrossBoardPartialOverlapMulti for the starsPerGroup-agnostic
      // algebra behind it.
      { key: 'crossBoardPartialOverlapMulti',  fn: () => this.hintCrossBoardPartialOverlapMulti() },
      // Tiles rule 3.
      { key: 'tileDisjointQuotaFill',          fn: () => this.hintTileDisjointQuotaFill() },
      { key: 'regionLineQuotaFillStrong',      fn: () => this.hintRegionLineQuotaFill('strong') },
      { key: 'regionLinePartitionForcedStrong',    fn: () => this.hintRegionLinePartitionForced('strong') },
      { key: 'regionLinePartitionTrappedStrong',   fn: () => this.hintRegionLinePartitionTrapped('strong') },
      // Restored from pre-experiment.
      { key: 'unitCompletionSatisfiesOtherUnitStrong', fn: () => this.hintUnitCompletionSatisfiesOtherUnit('strong') },
      { key: 'disjointUnitRegionSyncMulti2',   fn: () => this.hintDisjointUnitRegionSyncMulti(2) },
      // Tiles rule 4 -- see the section comment above hintTilePairQuotaFill.
      // Moved here (was the very start of Expert) per a manual scoring
      // reorder -- matches Python's composite_scorer.py.
      { key: 'tilePairQuotaFill',              fn: () => this.hintTilePairQuotaFill() },
      // Cross-board pin, 3-region case -- see the 2-region case at the
      // start of Expert.
      { key: 'crossBoardPinnedMulti3Row',      fn: () => this.hintCrossBoardRegionPinnedMulti(3, "Row") },
      { key: 'crossBoardPinnedMulti3Col',      fn: () => this.hintCrossBoardRegionPinnedMulti(3, "Column") },
      // A region or PAIR of regions needing K stars inside another region or
      // pair needing K stars (at least one side a pair; groups of 3+ regions
      // aren't considered). See hintRegionSubsetExpert in solver-rules-common.js.
      { key: 'regionSubsetExpert',             fn: () => this.hintRegionSubsetExpert() },
      // Region-pair hybrid enumeration (stars, then dots; each preceded by
      // its tile-shaped version), then region algebra -- see the section
      // comments above hintRegionPairStars/hintRegionAlgebra in
      // solver-rules-common.js.
      { key: 'regionPairTileStar',             fn: () => this.hintRegionPairTileStar() },
      { key: 'regionPairStars',                fn: () => this.hintRegionPairStars() },
      { key: 'regionPairTileDots',             fn: () => this.hintRegionPairTileDots() },
      { key: 'regionPairDots',                 fn: () => this.hintRegionPairDots() },
      { key: 'regionAlgebra',                  fn: () => this.hintRegionAlgebra() },
      { key: 'lookaheadDotsSingleBoard',       fn: () => this.hintLookaheadDotsSingleBoard() },
      // Partial subset where either side is a union of two units -- hardest
      // rule in Expert. See the section comment above hintPartialSubset.
      { key: 'partialSubsetUnion',             fn: () => this.hintPartialSubsetUnion() },
      // Grandmaster
      // Region algebra whose two units are apart (don't share an edge); the
      // touching case is Expert, above -- see the section comment above
      // hintRegionAlgebra. Matches Python's rule_region_algebra_apart.
      { key: 'regionAlgebraApart',             fn: () => this.hintRegionAlgebra(true) },
      // Cross-board region/line quota fill + partition forced -- see the
      // section comment above hintCrossBoardRegionLineQuotaFill. Genuinely
      // cross-board only (same-board matches are already caught by the
      // Expert-tier regionLineQuotaFillStrong/regionLinePartitionForcedStrong
      // above), so this is strictly additional reasoning, not a duplicate
      // of those. Forced-star runs first, same convention as every other
      // weak/any/dots-style pairing in this list. Matches Python's
      // rule_crossboard_region_line_partition_forced/
      // rule_crossboard_region_line_quota_fill in rules_multi_star.py --
      // unlike the N-stage lookahead rules below, these are bounded by the
      // (small) number of regions touching one line, not a full board
      // sweep, so they stay enabled here.
      { key: 'crossBoardRegionLinePartitionForced', fn: () => this.hintCrossBoardRegionLinePartitionForced() },
      { key: 'crossBoardRegionLineQuotaFill',        fn: () => this.hintCrossBoardRegionLineQuotaFill() },
      // Tiles rule 4b -- see the section comment above hintTilePairQuotaFill.
      // The 3-or-more-tile generalization of hintTilePairQuotaFill
      // (Expert, above). Not cross-board -- slotted after the two
      // cross-board rules above purely by convention (every other
      // Grandmaster entry here is cross-board-only), not because it
      // depends on them. Matches Python's rule_tile_pair_quota_fill_
      // grandmaster in rules_multi_star.py.
      { key: 'tilePairQuotaFillGrandmaster',   fn: () => this.hintTilePairQuotaFillGrandmaster() },
      // Cross-board lookahead-dots: moved here (was Expert, right after
      // lookaheadDotsSingleBoard) to match Python's identical reorder --
      // see the comment above rule_lookahead_dots in composite_scorer.py.
      // Same cheap one-round speculative placement as lookaheadDotsSingleBoard
      // above, but the contradiction only shows up by combining two
      // different regions' remaining quotas across BOTH boards after
      // committing to the hypothetical star -- too much to track by hand
      // at Expert.
      { key: 'lookaheadDots',                  fn: () => this.hintLookaheadDots() },
      // No multi-stage lookahead for 2★+ (the hintLookahead(n) loops and the
      // 1-stage experiment were removed 2026-10-18: repeated propagation is
      // too hard to explain to a player). 1★'s lookahead1/2/3/8
      // (solver-rules-single.js) are untouched.
      { key: 'fromSolution',                  fn: () => this.hintFromSolution() },
    ];
  };
}
