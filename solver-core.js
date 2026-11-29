import { CELL, HINT_COLOR, HINT_SOURCE_VARIANTS, TILE_OUTLINE_COLORS } from './constants.js';
import { getNeighbors8, cellsAdjacent, rowIndices, colIndices, isRegionlessBoard } from './geometry.js';

// _enumerateUnitCompletions bails out (returns null, same as "already at
// quota" -- every caller already treats that as "this unit contributes
// nothing", the correct behavior for "we didn't check" as much as "we
// checked and there's nothing") once a unit's completion count would
// plausibly exceed this. Past that many valid non-touching placements, no
// single cell is ever common to all of them (or excluded from all of
// them) -- the "every completion agrees" argument this enumeration exists
// to support just doesn't fire on unconstrained units that large, no
// matter how long you search.
//
// Gated on an estimate of C(avail, needed) (see _estimateCombos below),
// NOT a flat ratio of avail/needed -- a flat ratio breaks down badly for
// small `needed`: a region down to its last star (needed=1) with a dozen
// empty cells is cheap (C(12,1)=12, no combinatorial blowup at all, since
// there's nothing to combine) but would trip a naive "avail > 4x needed"
// check anyway, silently discarding perfectly ordinary, fast, and
// sometimes-genuinely-forced deductions. (Caught by testing this fix
// against a 2-star puzzle -- see git history.) C(avail, needed) is what
// actually drives the search cost, so it's what the cutoff is on.
//
// Measured on a real 21x21/5-star puzzle with a few intentionally
// oversized leftover regions (see small_region_frac in
// tools/solution_first_core.py): a 97-cell region's weak-mode enumeration
// alone took ~19s at its start-of-game size (needed=5) for zero payoff --
// C(97,5) is on the order of 64 million. At the 500,000 threshold below,
// real (adjacency-pruned) completion counts were still only in the
// hundreds of thousands, nowhere near unanimous, so there's real margin
// here, not just a lucky cutoff. Tune if some puzzle shape ever proves
// this too aggressive or too lax.
const ENUMERATION_COMBO_CAP = 500000;

// Most combos kept across all cached completion lists (see
// _unitCompletionsByLevel), roughly 100 bytes each in Node and less in a
// browser. Past it the least recently used lists are dropped and recomputed
// when next asked for: the same hints, but slower. Only very large puzzles get
// there: 25x25_mono #2010 wants 5 million, and under this limit takes about
// twice as long per hint with less than half the memory. Half this limit made
// it six times slower.
const COMPLETION_CACHE_MAX_COMBOS = 2000000;

// Cheap, early-exiting estimate of C(m, k) (the binomial coefficient) --
// only ever needs `k` multiply/divide steps (k is a star count, always
// small in practice), and bails the moment the running product clears
// `cap` since callers only care "is this over the cap", not the exact
// value.
function estimateCombos(m, k, cap) {
  if (k <= 0 || k > m) return 0;
  let result = 1;
  for (let i = 0; i < k; i++) {
    result = (result * (m - i)) / (i + 1);
    if (result > cap) return result;
  }
  return result;
}

// Core solving engine: precomputation, generic unit/board helpers, the
// getHint() dispatcher, simulation/lookahead machinery, and symmetry
// detection -- everything that's already agnostic to starsPerGroup.
//
// Rule implementations themselves live in the sibling solver-rules-*.js
// files, mixed onto this class's prototype (see solver.js, which assembles
// them -- the same applyX(Class) convention rules.js uses for
// StarBattleGame). getHint() picks between _getSingleStarRuleList() and
// _getMultiStarRuleList(), each supplied by one of those mixins.
export class PuzzleSolver {
  // --- Setup & Utilities ---
  constructor(game) {
    this.game = game;
    this.n = game.n;
    this.starsPerGroup = game.starsPerGroup || 1;

    // [0, 1, ..., numBoards - 1] -- shared by every rule that needs to
    // iterate all boards, instead of each writing its own `for (let bIdx
    // = 0; bIdx < this.game.regions.length; bIdx++)` or
    // `Array.from({length: this.game.regions.length}, (_, i) => i)`.
    // Never mutated after construction, so safe to share by reference.
    this.boardIndices = this.game.regions
      ? Array.from({ length: this.game.regions.length }, (_, i) => i)
      : [];

    // Void cells are tracked here rather than in game.state, so hint logic
    // can treat them as always-dot without mutating the real board state.
    this.voidIndices = new Set();
    if (this.game.regions) {
      this.game.regions.forEach((regionString) => {
        for (let i = 0; i < regionString.length; i++) {
          if (regionString[i] === '*') {
            this.voidIndices.add(i);
          }
        }
      });
    }

    // Precompute values required by multiple hint functions.
    this.units = this.getAllUnits();
    this.axisIndices = {
      Row: this.getAxisIndices("Row"),
      Column: this.getAxisIndices("Column"),
    };

    // Map each cell to every unit (row/column/region, across all boards) that contains
    // it, so we can quickly tell whether a candidate placement would overload a unit
    // other than the one currently being solved.
    this._unitsByCell = Array.from({ length: this.n * this.n }, () => []);
    this.units.forEach(u => {
      u.indices.forEach(idx => this._unitsByCell[idx].push(u));
    });

    // Precompute and cache board symmetry properties.
    const mainDiagFn = i => (i % this.n) * this.n + Math.floor(i / this.n);
    const antiDiagFn = i => (this.n-1 - i%this.n) * this.n + (this.n-1 - Math.floor(i/this.n));
    this.isMainDiagonalSymmetric = this._isBoardSymmetric(mainDiagFn) || this._computeInternalDiagonalSymmetry(mainDiagFn);
    this.isAntiDiagonalSymmetric = this._isBoardSymmetric(antiDiagFn) || this._computeInternalDiagonalSymmetry(antiDiagFn);
    this.internalRotation180   = this._computeInternalRotation180();
    this.crossboardRotation180 = this._computeCrossboardRotation180();

    // Hint cycling state.
    this.lastStateString  = null;
    this.currentHintType  = null;
    this.currentHintIndex = 0;
    // Index into the current rule list of the rule that matched last time
    // for the current board state -- lets getHint() resume scanning there
    // instead of re-running every earlier (already-known-empty) rule on
    // every click. See getHint() for why this is safe.
    this.lastMatchedRuleIndex = 0;
  }

  // Reads a cell's state, reporting void cells as DOT regardless of what's
  // actually stored there (see voidIndices above).
  vState(idx, stateArray = this.game.state) {
    if (this.voidIndices.has(idx)) return CELL.DOT;
    return stateArray[idx];
  }

  // Small memoization helper: several expensive computations (unit
  // completion enumeration, tiling scans, region/line guarantee tallies)
  // independently trigger the SAME work when called more than once within
  // one getHint() pass -- e.g. hintUnitPlacementForced alone calls
  // _unitCompletionsByLevel for every unit up to 3 times per level (once
  // per filterCondition), and separate rules (hintTile*, the region/line
  // quota-fill family) each ask the same underlying question again.
  // this.game.state never changes mid-call (lookahead rules only ever
  // mutate sandboxed copies), so a cache hit is always safe to reuse for
  // as long as `cacheKey` stays keyed on a snapshot of it, rather than on
  // tracked mutation sites.
  _cachedOnState(cacheKey, computeFn) {
    const stateString = this.game.state.join(',');
    if (!this._stateCache) this._stateCache = {};
    const bucket = this._stateCache[cacheKey];
    if (bucket && bucket.stateString === stateString) return bucket.value;
    const value = computeFn();
    this._stateCache[cacheKey] = { stateString, value };
    return value;
  }

  // Get all units (rows, columns, and regions).
  getAllUnits() {
    const n = this.n;
    const units = [];

    // Rows (Shared)
    for (let r = 0; r < n; r++) {
      units.push({ indices: rowIndices(n, r), label: `Row ${r + 1}` });
    }

    // Columns (Shared)
    for (let c = 0; c < n; c++) {
      units.push({ indices: colIndices(n, c), label: `Column ${String.fromCharCode(65 + c)}` });
    }

    if (!this.game.regions) {
      console.error("Regions data is missing from the game instance!");
      return units;
    }

    // Regions (board-specific indices)
    this.game.regions.forEach((regionString, boardIdx) => {
      // A regionless ("shapeless") board has no real region partition to
      // add units for -- see isRegionlessBoard's comment. Skipping it here
      // (rather than emitting one board-spanning region) is what keeps
      // that board's stars constrained by rows/columns/adjacency only.
      if (isRegionlessBoard(regionString)) return;

      // '*' marks void cells, which belong to no region.
      const regionIds = [...new Set(regionString.split(''))].filter(id => id !== '*');
      regionIds.forEach(id => {
        const indices = [];
        for (let j = 0; j < regionString.length; j++) {
          if (regionString[j] === id) indices.push(j);
        }
        units.push({
          indices,
          label: `Board ${boardIdx + 1} Region ${id}`,
          boardIdx: boardIdx
        });
      });
    });

    return units;
  }

  // Get unsolved regions on the specified board.
  getUnsolvedRegions(boardIdx) {
    return this.units.filter(u =>
      this._unitKind(u) === "region" &&
      u.boardIdx === boardIdx &&
      !u.indices.some(i => this.vState(i) === CELL.STAR)
    );
  }

  // Get regions on the specified board that still need at least one more star,
  // paired with how many they still need. Unlike getUnsolvedRegions (which assumes
  // 1 star per region and so treats any placed star as "solved"), this correctly
  // handles regions that already have some, but not all, of their stars placed.
  getRegionsNeedingStars(boardIdx) {
    return this.units
      .filter(u => this._unitKind(u) === "region" && u.boardIdx === boardIdx)
      .map(region => ({
        region,
        remaining: this.starsPerGroup - region.indices.filter(i => this.vState(i) === CELL.STAR).length
      }))
      .filter(({ remaining }) => remaining > 0);
  }

  // Get cell indices grouped by axis (Row or Column).
  getAxisIndices(axis) {
    const n = this.n;
    const build = axis === "Row" ? rowIndices : colIndices;
    return Array.from({ length: n }, (_, i) => build(n, i));
  }

  // Map cell indices to region labels.
  buildCellToRegionMap(boardIdx) {
    const map = {};
    this.units
      .filter(u => this._unitKind(u) === "region" && u.boardIdx === boardIdx)
      .forEach(reg => reg.indices.forEach(idx => { map[idx] = reg.label; }));
    return map;
  }

  // Get adjacent neighbor cell indices (8-way).
  getNeighbors(idx) {
    return getNeighbors8(idx, this.n);
  }

  // Generate combinations of size k.
  getCombinations(array, k) {
    const result = [];
    const fn = (start, prev) => {
      if (prev.length === k) {
        result.push(prev);
        return;
      }
      for (let i = start; i < array.length; i++) {
        fn(i + 1, [...prev, array[i]]);
      }
    };
    fn(0, []);
    return result;
  }

  _areDisjoint(sets) {
    const seen = new Set();
    for (const s of sets) {
      for (const item of s) {
        if (seen.has(item)) return false;
        seen.add(item);
      }
    }
    return true;
  }

  // Find all regions containing the cell. Uses the precomputed
  // _unitsByCell index (cell -> every unit containing it) rather than
  // scanning every unit's full indices list.
  _getRegionsContaining(idx) {
    return this._unitsByCell[idx].filter(u => this._unitKind(u) === "region");
  }

  // Whether two cell indices are adjacent, including diagonally.
  _cellsAdjacent(a, b) {
    return cellsAdjacent(a, b, this.n);
  }

  // Row/Column/Region, based on a unit's label. Lives here (not in one of
  // the rule mixins) since it's used by core methods (_findAllBrokenUnits,
  // _getRegionsContaining, etc.) as well as both rule families.
  _unitKind(unit) {
    if (unit.label.startsWith("Row")) return "row";
    if (unit.label.startsWith("Col")) return "column";
    return "region";
  }

  // Enumerate every valid way to place a unit's remaining stars: combinations of the
  // unit's empty cells, of the size still needed, that don't touch each other or any
  // star already placed in the unit (even diagonally). Returns null if the unit is
  // already fully satisfied (no stars needed), or [] if it has no valid completions.
  //
  // When `strong` is true (the default), completions that would overload some OTHER
  // row/column/region past its star quota are also filtered out. When false, only the
  // adjacency rule above is applied — a cheaper but weaker over-approximation that
  // ignores the rest of the board.
  //
  // `quota` defaults to starsPerGroup (the normal case: how many stars a real unit
  // needs), but can be overridden for synthetic combined units -- e.g. a pair of
  // adjacent rows needs 2 * starsPerGroup in total. The capacity check below still
  // enforces starsPerGroup on any OTHER real unit a combo touches (including the two
  // individual rows/cols/regions making up a pair), since that's never overridden.
  //
  // `state` optionally overrides what counts as STAR/NONE/DOT for each cell -- pass a
  // sandboxed lookahead state array to evaluate completions against a speculative board
  // instead of the live game state. Defaults to null, meaning "read the real board via
  // this.vState" (unchanged behavior for every existing call site).
  //
  // `visibleBoardIdx` optionally restricts the strong-mode capacity check to only
  // consider OTHER units belonging to that one board (region units on a different
  // board are ignored -- rows/columns are board-agnostic and always considered).
  // Defaults to null (no restriction, the normal case). This exists so a "single
  // board" lookahead check can reason about a shared row/column's capacity without
  // silently pulling in the OTHER board's region layout, which that check is
  // specifically meant not to depend on.
  //
  // Generation itself is a backtracking search over `avail` (in the same
  // index order `getCombinations` would enumerate, so results come out in
  // the same order as before) that prunes a candidate cell the instant
  // it's adjacent to an already-chosen cell or an existing star, instead
  // of generating every size-`needed` combination up front and filtering
  // adjacency violations out afterward (what this used to do, via
  // `getCombinations(avail, needed).filter(...)`). Pruning during
  // construction cuts off whole branches of the search tree before they're
  // ever built, rather than paying to build them and then throwing them
  // away -- a real cost on wide rows/columns/regions, where adjacent-cell
  // rejections are common.
  //
  // In strong mode, the capacity check is ALSO applied incrementally
  // during construction, not just once a complete combo reaches the leaf:
  // each other unit's remaining capacity is precomputed once up front, and
  // a running per-other-unit tally of the combo-in-progress is checked
  // before a candidate cell is added, pruning the instant a choice would
  // exceed some touched unit's capacity. This is safe because that tally
  // only grows within a branch (cells are only added, never swapped out
  // for a smaller count) -- so any combo completed past that point would
  // have failed the old leaf-only check anyway, and skipping it just
  // avoids exploring branches that were already guaranteed to be
  // discarded, without changing which combos end up in `results` or the
  // order they're found in.
  _enumerateUnitCompletions(unit, strong = true, quota = this.starsPerGroup, state = null, visibleBoardIdx = null) {
    const readState = state ? (i => state[i]) : (i => this.vState(i));
    const stars = unit.indices.filter(i => readState(i) === CELL.STAR);
    const needed = quota - stars.length;
    if (needed <= 0) return null;

    const avail = unit.indices.filter(i => readState(i) === CELL.NONE);
    if (avail.length < needed) return [];
    if (estimateCombos(avail.length, needed, ENUMERATION_COMBO_CAP) > ENUMERATION_COMBO_CAP) return null;

    const results = [];

    if (!strong) {
      const tryFrom = (start, chosen) => {
        if (chosen.length === needed) {
          results.push(chosen.slice());
          return;
        }
        // Not enough cells left in `avail` to reach `needed`: prune.
        if (avail.length - start < needed - chosen.length) return;
        for (let i = start; i < avail.length; i++) {
          const cell = avail[i];
          if (stars.some(s => this._cellsAdjacent(s, cell))) continue;
          if (chosen.some(c => this._cellsAdjacent(c, cell))) continue;
          chosen.push(cell);
          tryFrom(i + 1, chosen);
          chosen.pop();
        }
      };
      tryFrom(0, []);
      return results;
    }

    // Strong mode: precompute each relevant OTHER unit's remaining
    // capacity once, and which other units each avail cell touches, so
    // the search below can prune a doomed partial combo incrementally
    // instead of only at the leaf.
    const remainingCapacity = new Map();
    const cellOtherUnits = new Map();
    for (const cell of avail) {
      const touched = [];
      for (const otherUnit of this._unitsByCell[cell]) {
        if (otherUnit.label === unit.label) continue;
        if (visibleBoardIdx !== null && otherUnit.boardIdx !== undefined && otherUnit.boardIdx !== visibleBoardIdx) continue;
        touched.push(otherUnit);
        if (!remainingCapacity.has(otherUnit)) {
          const existing = otherUnit.indices.filter(i => readState(i) === CELL.STAR).length;
          remainingCapacity.set(otherUnit, this.starsPerGroup - existing);
        }
      }
      cellOtherUnits.set(cell, touched);
    }

    const addedCount = new Map();
    const tryFrom = (start, chosen) => {
      if (chosen.length === needed) {
        results.push(chosen.slice());
        return;
      }
      // Not enough cells left in `avail` to reach `needed`: prune.
      if (avail.length - start < needed - chosen.length) return;
      for (let i = start; i < avail.length; i++) {
        const cell = avail[i];
        if (stars.some(s => this._cellsAdjacent(s, cell))) continue;
        if (chosen.some(c => this._cellsAdjacent(c, cell))) continue;

        const touched = cellOtherUnits.get(cell);
        let overCapacity = false;
        for (const otherUnit of touched) {
          const next = (addedCount.get(otherUnit) || 0) + 1;
          if (next > remainingCapacity.get(otherUnit)) { overCapacity = true; break; }
        }
        if (overCapacity) continue;

        for (const otherUnit of touched) addedCount.set(otherUnit, (addedCount.get(otherUnit) || 0) + 1);
        chosen.push(cell);
        tryFrom(i + 1, chosen);
        chosen.pop();
        for (const otherUnit of touched) addedCount.set(otherUnit, addedCount.get(otherUnit) - 1);
      }
    };
    tryFrom(0, []);
    return results;
  }

  // Shared by _enumerateUnitCompletions (strong mode) and
  // _unitHasValidCompletion below: does placing `combo` (a complete,
  // already adjacency-valid set of `unit`'s remaining stars) push any
  // OTHER row/column/region past its star quota? (`unit` itself is exact
  // by construction, so it's skipped.) Always checks against
  // this.starsPerGroup, never a caller-supplied `quota` override -- see
  // _enumerateUnitCompletions' own comment on why that's never overridden.
  _comboRespectsCapacity(combo, unit, readState, visibleBoardIdx) {
    const otherUnitCounts = new Map();
    for (const cell of combo) {
      for (const otherUnit of this._unitsByCell[cell]) {
        if (otherUnit.label === unit.label) continue;
        // visibleBoardIdx may also be an array of boards here (see
        // _boardsNeededForBreak).
        if (visibleBoardIdx !== null && otherUnit.boardIdx !== undefined
          && !(Array.isArray(visibleBoardIdx) ? visibleBoardIdx.includes(otherUnit.boardIdx) : otherUnit.boardIdx === visibleBoardIdx)) continue;
        otherUnitCounts.set(otherUnit, (otherUnitCounts.get(otherUnit) || 0) + 1);
      }
    }
    for (const [otherUnit, addCount] of otherUnitCounts) {
      const existing = otherUnit.indices.filter(i => readState(i) === CELL.STAR).length;
      if (existing + addCount > this.starsPerGroup) return false;
    }
    return true;
  }

  // Cheap existence-only counterpart to _enumerateUnitCompletions (always
  // "strong" mode -- the only mode _isBoardBroken/_findAllBrokenUnits ever
  // need), for callers that only ask "does `unit` have AT LEAST ONE valid
  // way to place its remaining stars", never the completions themselves.
  // Short-circuits the same adjacency-pruned backtracking search the
  // moment it finds one valid combo, instead of continuing to enumerate
  // the rest. This is the main cost inside every lookahead-family rule
  // (hintLookahead*, hintLookaheadDots*): each speculative placement calls
  // _isBoardBroken/_findAllBrokenUnits once, which check EVERY row/column/
  // region in turn, and the common case -- a unit that turns out not to be
  // broken -- used to still pay for a full enumeration just to conclude
  // "yes, completions exist"; existence usually resolves almost
  // immediately instead.
  //
  // Returns true when `unit` is already at quota (needed <= 0) -- matches
  // _enumerateUnitCompletions returning null there, which callers treat as
  // "not broken" (over-quota is caught by a separate check).
  _unitHasValidCompletion(unit, quota = this.starsPerGroup, state = null, visibleBoardIdx = null) {
    const readState = state ? (i => state[i]) : (i => this.vState(i));
    const stars = unit.indices.filter(i => readState(i) === CELL.STAR);
    const needed = quota - stars.length;
    if (needed <= 0) return true;

    const avail = unit.indices.filter(i => readState(i) === CELL.NONE);
    if (avail.length < needed) return false;

    const tryFrom = (start, chosen) => {
      if (chosen.length === needed) {
        return this._comboRespectsCapacity(chosen, unit, readState, visibleBoardIdx);
      }
      if (avail.length - start < needed - chosen.length) return false;
      for (let i = start; i < avail.length; i++) {
        const cell = avail[i];
        if (stars.some(s => this._cellsAdjacent(s, cell))) continue;
        if (chosen.some(c => this._cellsAdjacent(c, cell))) continue;
        chosen.push(cell);
        if (tryFrom(i + 1, chosen)) return true;
        chosen.pop();
      }
      return false;
    };
    return tryFrom(0, []);
  }

  get completionCacheMaxCombos() {
    return COMPLETION_CACHE_MAX_COMBOS;
  }

  // Returns an array of "completion sets" for `unit` at the given
  // difficulty level -- each entry is _enumerateUnitCompletions' own return
  // value (null: unit already at quota; []: that scope alone already finds
  // the unit unsolvable; otherwise the valid combos), used by rules that
  // come in weak/intermediate/strong variants (hintUnitPlacementForced):
  //
  //  - 'weak': adjacency only, ignoring every other unit's capacity.
  //  - 'strong': full capacity check across every board's units at once --
  //    a deduction found here may require combining both boards' region
  //    layouts.
  //  - 'intermediate': the capacity check restricted to ONE board's units
  //    at a time. A region only has one board to check (its own). A
  //    row/column has none, so it's checked once per board in turn, since
  //    its own capacity conflicts could come from either board's regions.
  //    A caller unions results across entries: if a deduction holds under
  //    ANY single board's view alone, that's the easier "intermediate"
  //    reasoning -- no need to combine both boards' information.
  //
  // Weak and strong always return a single-entry array (uniform shape with
  // intermediate), so callers can treat all three levels identically.
  //
  // Cached per (unit, level, quota) for the current board state: this is
  // the shared low-level primitive behind hintUnitPlacementForced (called
  // up to 3x per level, once per filterCondition, all asking the exact
  // same question), _regionLineGuaranteesImpl,
  // _regionLinePartitionGuaranteesImpl (a separate full sweep over the
  // same units at the same level), and hintUnitCompletionSatisfiesOtherUnit
  // -- without this, a single getHint() call can redo the same expensive
  // enumeration for the same unit many times over.
  //
  // The cache key is deliberately NOT the whole board (unlike
  // _cachedOnState, used elsewhere): _enumerateUnitCompletions only ever
  // looks at `unit`'s own cells, plus -- in strong/intermediate mode --
  // the star COUNT (not full state) of every OTHER unit sharing a cell
  // with `unit` (see _comboRespectsCapacity). A cell changing three
  // regions away doesn't affect this unit's answer at all, but a
  // whole-board key would invalidate it anyway. On a large, many-round
  // solve (a stuck/Hard/UNSOLVED puzzle can run hundreds of getHint()-
  // equivalent rounds internally, each deciding one or two cells) that
  // means EVERY unit's enumeration got redone from scratch EVERY round
  // under the old keying, even for units nowhere near whatever changed.
  // Python port measured 1.23x-1.58x faster (9x9/13x13/17x17 sample,
  // byte-identical scores/tiers/solved across 1,500 verified puzzles)
  // after narrowing the key this same way -- see engine.py's
  // _unit_completions_by_level. _unitDeps (below) precomputes the
  // dependency set once per unit -- it's structural (which units share a
  // cell), not board state, so it never needs recomputing mid-solve.
  _unitCompletionsByLevel(unit, level, quota = this.starsPerGroup) {
    const deps = this._unitDeps(unit);
    const ownState = unit.indices.map(i => this.vState(i)).join(',');
    const depState = [...deps.values()]
      .map(ou => `${ou.label}:${ou.indices.filter(i => this.vState(i) === CELL.STAR).length}`)
      .sort()
      .join('|');
    // Only the LATEST answer per (unit, level, quota) is kept. A completion
    // list can run to hundreds of thousands of combos, and a superseded one
    // is almost never asked for again (boards mostly only fill up; after an
    // undo it's simply recomputed), so keeping one per past board state grew
    // without bound -- gigabytes after ~100 hints on a 25x25.
    if (!this._unitCompletionsCache) {
      this._unitCompletionsCache = new Map(); // least recently used first
      this._cachedCombos = 0;
    }
    const slot = `${unit.label}|${level}|${quota}`;
    const stateKey = `${ownState}|${depState}`;
    const cached = this._unitCompletionsCache.get(slot);
    if (cached) {
      this._unitCompletionsCache.delete(slot);
      if (cached.stateKey === stateKey) {
        this._unitCompletionsCache.set(slot, cached);
        return cached.value;
      }
      // Stale: dropped before its replacement is enumerated, so both are
      // never held at once.
      this._cachedCombos -= cached.size;
    }
    let value;
    if (level === 'weak') value = [this._enumerateUnitCompletions(unit, false, quota)];
    else if (level === 'strong') value = [this._enumerateUnitCompletions(unit, true, quota)];
    else {
      const scopes = unit.boardIdx !== undefined ? [unit.boardIdx] : this.boardIndices;
      value = scopes.map(bIdx => this._enumerateUnitCompletions(unit, true, quota, null, bIdx));
    }
    const size = value.reduce((total, list) => total + (list?.length ?? 0), 0);
    this._unitCompletionsCache.set(slot, { stateKey, value, size });
    this._cachedCombos += size;
    for (const [oldSlot, old] of this._unitCompletionsCache) {
      if (this._cachedCombos <= this.completionCacheMaxCombos || oldSlot === slot) break;
      this._unitCompletionsCache.delete(oldSlot);
      this._cachedCombos -= old.size;
    }
    return value;
  }

  // Every OTHER unit sharing at least one cell with `unit` -- the
  // complete set _comboRespectsCapacity could ever consult for this
  // unit's strong/intermediate-mode capacity check. Purely structural
  // (depends only on the board's fixed unit/cell layout, never on board
  // state), so this is computed once per unit per puzzle and reused for
  // the rest of the solve.
  _unitDeps(unit) {
    if (!this._unitDepsCache) this._unitDepsCache = new Map();
    if (!this._unitDepsCache.has(unit.label)) {
      const deps = new Map();
      for (const cell of unit.indices) {
        for (const otherUnit of this._unitsByCell[cell]) {
          if (otherUnit.label === unit.label) continue;
          deps.set(otherUnit.label, otherUnit);
        }
      }
      this._unitDepsCache.set(unit.label, deps);
    }
    return this._unitDepsCache.get(unit.label);
  }

  // --- Hint Dispatch ---

  // advance=false re-returns the hint last shown for this exact board state
  // (if any) instead of cycling to the next one -- for a player who clicked
  // away from a complex hint and wants it back, not a different one.
  getHint({ advance = true } = {}) {
    const rules = this.starsPerGroup === 1
      ? this._getSingleStarRuleList()
      : this._getMultiStarRuleList();

    // Detect board-state changes; reset cycling when the board changes.
    const stateString = this.game.state.join(',');
    if (stateString !== this.lastStateString) {
      this.lastStateString  = stateString;
      this.currentHintType  = null;
      this.currentHintIndex = 0;
      this.lastMatchedRuleIndex = 0;
      this._lastShownHint = null;
    }

    if (!advance && this._lastShownHint) return this._lastShownHint;

    // Resume scanning from the rule that matched last time for this exact
    // board state, instead of re-running every earlier rule from scratch
    // on every click. Safe because nothing mutates this.game.state during
    // hint evaluation (lookahead rules only ever mutate sandboxed copies),
    // so every rule before lastMatchedRuleIndex is guaranteed to still
    // return no hints against this same, unchanged state.
    const startAt = this.lastMatchedRuleIndex;

    for (let i = startAt; i < rules.length; i++) {
      const { key, fn } = rules[i];
      const hints = fn();
      if (!hints || hints.length === 0) continue;
      // Tag each hint with its rule so getNudge (solver-nudges.js) can pick
      // that rule's nudge wording / exemption.
      for (const h of hints) h.ruleKey = key;

      if (key !== this.currentHintType) {
        this.currentHintType  = key;
        this.currentHintIndex = 0;
        this.currentHints     = this._buildHintBatch(hints, rules, i);
      }
      this.lastMatchedRuleIndex = i;

      const hint = this.currentHints[this.currentHintIndex % this.currentHints.length];
      this.currentHintIndex++;
      this._lastShownHint = hint;
      return hint;
    }
    this.lastMatchedRuleIndex = 0;
    this._lastShownHint = null;
    return null;
  }

  // When the matched rule only has one hint to show, every click would
  // otherwise just re-show that exact same hint forever. Pad the list with
  // up to 4 hints (randomly sampled if there are more) from the
  // next-easiest rule that also finds something -- skipping fromSolution,
  // the last-resort fallback, since padding with "just look at the answer"
  // isn't a real hint. The original hint always comes first (easier tier
  // before harder), with the padding appended after.
  //
  // Except checkForErrors: padding past it would mean showing the player
  // a real deduction hint in the same breath as "fix your mistake first",
  // which doesn't make sense -- there's nothing to deduce from a board
  // that's currently wrong. That hint should just stand alone.
  // Tag for hints that reason about ONE row/column/region ("one-unit"
  // family: the tile rules and unit-placement-forced at every level). Used
  // only by _isRedundantPadding below.
  _unitObservation(unit) {
    return { family: 'one-unit', unit: unit.label };
  }

  // A padding candidate is redundant when it's the same kind of observation
  // about the same unit as the primary hint (e.g. the weak forced-placement
  // version of a region-tile deduction, or the strong version of a weak one)
  // and marks nothing the primary doesn't already mark. Padding is meant to
  // show the player OTHER things they might have noticed, so a repeat of the
  // primary's own observation is dropped. Hints without an `observation` tag
  // are never judged redundant.
  _isRedundantPadding(primary, candidate) {
    const a = primary.observation, b = candidate.observation;
    if (!a || !b || a.family !== b.family || a.unit !== b.unit) return false;
    const key = m => `${m.idx}:${m.color}`;
    const have = new Set((primary.marks || []).map(key));
    return (candidate.marks || []).every(m => have.has(key(m)));
  }

  // The padding for a single-hint primary comes from the next applicable
  // rule; if every hint it offers is redundant (see above), look at up to
  // PADDING_LOOKAHEAD further applicable rules for something new, and use no
  // padding if none has anything.
  _buildHintBatch(hints, rules, matchedIndex) {
    const PADDING_LOOKAHEAD = 3;
    const batch = this._shuffle(hints.slice());
    if (batch.length > 1) return batch;
    if (rules[matchedIndex].key === 'checkForErrors') return batch;

    let applicableSeen = 0;
    for (let j = matchedIndex + 1; j < rules.length && applicableSeen < PADDING_LOOKAHEAD; j++) {
      const { key, fn } = rules[j];
      if (key === 'fromSolution') continue;
      const nextHints = fn();
      if (!nextHints || nextHints.length === 0) continue;
      for (const h of nextHints) h.ruleKey = key;
      applicableSeen++;
      const fresh = nextHints.filter(h => !this._isRedundantPadding(batch[0], h));
      if (fresh.length === 0) continue;
      const padding = this._shuffle(fresh).slice(0, 4);
      return [...batch, ...padding];
    }
    return batch;
  }


  // --- Hint Formatters ---

  // Turns a unit (region OR row/col) into one-or-more regionOutline entries
  // for renderer.js's _applyRegionOutlines. A region outlines on its own
  // board; a board-agnostic row/col (boardIdx undefined) outlines on EVERY
  // board, since it applies identically to all of them. Shared by several
  // hint formatters below that outline a named unit instead of filling its
  // cells -- see _buildRegionOutlineSvg's own comment for the prototype
  // this generalizes from (region_subset_sync).
  _outlineEntriesFor(unit, color) {
    const boards = unit.boardIdx !== undefined ? [unit.boardIdx] : this.boardIndices;
    return boards.map(boardIdx => ({ indices: unit.indices, color, boardIdx }));
  }

  // Turns a list/set of 0-indexed board indices into a display phrase, e.g.
  // "Board 1", "Board 1 and Board 2", or "Board 1, Board 2 and Board 3".
  // Used so cross-board hint text names its boards explicitly instead of
  // leaving the player to guess which ones are involved.
  // Board mentions in running text are lowercase ("board 1", "boards 1 and 2").
  _describeBoards(boardIdxs) {
    return this._describeBoardNumbers(boardIdxs);
  }

  // "a" / "a and b" / "a, b, and c" -- the one list style every hint uses.
  _joinList(items) {
    if (items.length <= 1) return items[0] ?? '';
    if (items.length === 2) return `${items[0]} and ${items[1]}`;
    return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
  }

  // Lowercase board-number phrase for running text: "board 1",
  // "boards 1 and 2", "boards 1, 2, and 3".
  _describeBoardNumbers(boardIdxs) {
    const nums = [...new Set(boardIdxs)].sort((a, b) => a - b).map(b => String(b + 1));
    return `${nums.length === 1 ? 'board' : 'boards'} ${this._joinList(nums)}`;
  }

  // Row/column list for running text, e.g. "rows 3 and 4" or "columns B, D,
  // and E". `axis` is "Row" or "Column"; `unitIdxs` are 0-based row/column
  // numbers. Rows are numbered from 1, columns lettered from A.
  // Four or more adjacent lines read as a range ("rows 2–7").
  _describeLines(axis, unitIdxs) {
    const sorted = [...unitIdxs].sort((a, b) => a - b);
    const name = i => axis === "Row" ? String(i + 1) : String.fromCharCode(65 + i);
    const word = `${axis.toLowerCase()}${sorted.length === 1 ? '' : 's'}`;
    const adjacent = sorted.every((u, k) => k === 0 || u === sorted[k - 1] + 1);
    if (sorted.length >= 4 && adjacent) return `${word} ${name(sorted[0])}–${name(sorted[sorted.length - 1])}`;
    return `${word} ${this._joinList(sorted.map(name))}`;
  }

  // How a hint refers to one unit: rows and columns by name ("row 3",
  // "column B"), since the picture alone doesn't always say which line is
  // meant; regions are just "this region" (they have no names).
  _unitRef(unit) {
    return this._unitKind(unit) === "region" ? 'this region'
      : unit.label.replace(/^(Row|Column)/, m => m.toLowerCase());
  }

  _unitRefCap(unit) {
    return this._cap(this._unitRef(unit));
  }

  _cap(text) {
    return text[0].toUpperCase() + text.slice(1);
  }

  // Opening clause naming how much of the board a weak/intermediate/strong
  // rule took into account ('' for weak). Prepend with _withLead.
  _levelLead(level) {
    return level === 'intermediate' ? 'Given the star limits elsewhere on this board, '
      : level === 'strong' ? 'Given the star limits on every board, '
      : '';
  }

  _withLead(lead, text) {
    return lead ? lead + text[0].toLowerCase() + text.slice(1) : text;
  }

  // A line (row/column) named in running text, from the 'row'/'col' kind
  // and 0-based index the line-based rules carry: "row 3", "column B".
  _lineName(kind, lineIdx) {
    return this._describeLines(kind === 'row' ? "Row" : "Column", [lineIdx]);
  }

  // The 0-based index of a row/column unit (from its first cell).
  _lineIdxOfUnit(unit) {
    return this._unitKind(unit) === "row" ? Math.floor(unit.indices[0] / this.n) : unit.indices[0] % this.n;
  }

  formatSubsetHint(sourceRegs, targetRegs, targets, sourceBoardIdx, targetBoardIdx) {
    // Both the source group and target group are physical grid cells that
    // exist on every board -- the deduction just happens to be justified by
    // region definitions on sourceBoardIdx and targetBoardIdx specifically.
    // So marks are shown on every board actually involved (both boards, or
    // just one if they're the same), not source-only-on-its-board and
    // target-only-on-its-board -- that would leave, say, a 3-board puzzle's
    // board 2 correctly blank but board 1 and board 3 each only showing
    // half the picture.
    const involvedBoards = [...new Set([sourceBoardIdx, targetBoardIdx])];

    // Prototype: outline each group's full region shape(s) on their own
    // board instead of filling the source group's still-open cells (and,
    // previously, giving the target group no visual treatment at all --
    // the "is A's shape really inside B's?" question this hint answers was
    // only ever shown via inference from the dots, never the shapes
    // themselves). See renderer.js's _buildRegionOutlineSvg.
    const regionOutlines = [
      { indices: sourceRegs.flatMap(r => r.indices), color: 'blue', boardIdx: sourceBoardIdx },
      { indices: targetRegs.flatMap(r => r.indices), color: 'brown', boardIdx: targetBoardIdx },
    ];

    const crossBoard = sourceBoardIdx !== targetBoardIdx;
    const groupName = (regs) => regs.length === 1 ? 'region'
      : regs.length === 2 ? 'region-pair' : `${regs.length}-region group`;
    const description = `The empty cells of the blue-outlined ${groupName(sourceRegs)} `
      + `are contained in the brown-outlined ${groupName(targetRegs)}.`;

    // Inside the larger (target) group, fill the smaller (source) group's
    // empty cells in the source's own outline color, so the "fits inside"
    // relationship reads directly on the target's board -- including when
    // that's a different board than the source's own outline is drawn on.
    const sourceEmpty = sourceRegs.flatMap(r => r.indices.filter(i => this.vState(i) === CELL.NONE));

    return {
      boardIdx: crossBoard ? undefined : sourceBoardIdx,
      description,
      highlights: sourceEmpty.map(idx => ({ idx, color: HINT_COLOR.SOURCE, boards: [targetBoardIdx] })),
      marks: targets.map(idx => ({ idx, color: HINT_COLOR.TARGET, boards: involvedBoards })),
      regionOutlines,
    };
  }

  formatCrossBoardHint(combo, targets, axis, uList) {
    // Each trapped region gets its own color (TILE_OUTLINE_COLORS[i] for
    // its outline, the matching HINT_SOURCE_VARIANTS[i] fill): outlined on
    // its own board, and its empty cells shaded on every OTHER board --
    // the regions come from different boards, so without the shading no
    // single board shows all of them lining up in the same rows/columns.
    const regionOutlines = [];
    const highlights = [];
    combo.forEach((r, i) => {
      const home = r.original.boardIdx;
      regionOutlines.push(...this._outlineEntriesFor(r.original, TILE_OUTLINE_COLORS[i % TILE_OUTLINE_COLORS.length]));
      const otherBoards = this.boardIndices.filter(b => b !== home);
      const fill = HINT_SOURCE_VARIANTS[i % HINT_SOURCE_VARIANTS.length];
      for (const idx of r.availableIdxs) highlights.push({ idx, color: fill, boards: otherBoards });
    });

    const boardsInvolved = this._describeBoardNumbers(combo.map(r => r.original.boardIdx));
    return {
      boardIdx: undefined,
      // combo.length (trapped REGIONS) and uList.length (the ROW/COL
      // window size) only coincide for 1★ (every region needs exactly 1
      // star, so N regions always pin exactly N rows/cols by
      // construction) -- for 2★+, a region can need more than 1 star, so
      // fewer regions than the window size can still supply its entire
      // need. Use each count where it actually belongs.
      description: (combo.length === 1
        ? `The outlined region (from ${boardsInvolved}) satisfies`
        : `The ${combo.length} outlined regions (from ${boardsInvolved}) satisfy`)
        + ` ${this._describeLines(axis, uList)}.`,
      highlights,
      // Target cells are a row/column consequence -- board-agnostic by
      // construction (rows/columns are shared across every board), so no
      // `boards` override here; they broadcast to every board as before.
      marks: targets.map(idx => ({ idx, color: HINT_COLOR.TARGET })),
      regionOutlines,
    };
  }

  // --- Simulation ---

  // Clones the live board state into a speculative sandbox with a star
  // placed at `testIdx`, and void cells forced to DOT (mirroring vState).
  // Used by every lookahead-style rule that asks "what if a star went here?"
  _buildSpeculativeState(testIdx) {
    const state = [...this.game.state];
    this.voidIndices.forEach(idx => { state[idx] = CELL.DOT; });
    state[testIdx] = CELL.STAR;
    return state;
  }

  // Fisher-Yates shuffle (in place). Array.prototype.sort with a random
  // comparator is a well-known non-uniform "shuffle" -- this is the correct
  // version, used to randomize which equally-valid hint the player sees
  // first for a given rule.
  _shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  // Note: generalized to respect this.starsPerGroup (quota) rather than assuming
  // quota === 1, so this same function backs both the 1★ and 2★+ lookahead rules.
  // For starsPerGroup === 1 this reproduces the previous behavior exactly, since a
  // unit reaches its quota the instant it gets its first star.
  _applySimulatedRules(state) {
    const quota = this.starsPerGroup;

    // Adjacency dots always apply, regardless of quota -- stars can never touch.
    for (let i = 0; i < state.length; i++) {
      if (state[i] !== CELL.STAR) continue;
      for (const nb of this.getNeighbors(i)) {
        if (state[nb] === CELL.NONE) state[nb] = CELL.DOT;
      }
    }

    // Any unit (row/column/region) that has reached its star quota gets the rest
    // of its empty cells dotted out.
    for (const u of this.units) {
      const starCount = u.indices.filter(i => state[i] === CELL.STAR).length;
      if (starCount === quota) {
        u.indices.forEach(idx => {
          if (state[idx] === CELL.NONE) state[idx] = CELL.DOT;
        });
      }
    }

    // Forced star fill: if a unit's remaining empty cells exactly match how many
    // more stars it still needs, all of them must be stars.
    for (const u of this.units) {
      const noneIndices = u.indices.filter(i => state[i] === CELL.NONE);
      const starIndices = u.indices.filter(i => state[i] === CELL.STAR);
      const needed = quota - starIndices.length;
      if (needed > 0 && noneIndices.length === needed) {
        noneIndices.forEach(idx => { state[idx] = CELL.STAR; });
      }
    }
  }

  // Applies only the dots DIRECTLY implied by placing a single star at `idx`:
  // its neighbors always become dots, and any row/column/region that reaches
  // its star quota as a RESULT of this one placement gets the rest of its empty
  // cells dotted too. Unlike _applySimulatedRules this does one shallow pass
  // local to `idx`, not a full-board propagation.
  //
  // When boardIdx is given, only that board's region (for `idx`) is considered;
  // when null, every board's region containing `idx` is considered. Rows and
  // columns are always board-agnostic.
  _applyStarPlacementDots(state, idx, boardIdx = null) {
    const n = this.n;
    const quota = this.starsPerGroup;

    for (const nb of this.getNeighbors(idx)) {
      if (state[nb] === CELL.NONE) state[nb] = CELL.DOT;
    }

    const row = Math.floor(idx / n);
    const col = idx % n;
    [this.axisIndices.Row[row], this.axisIndices.Column[col]].forEach(indices => {
      const starCount = indices.filter(i => state[i] === CELL.STAR).length;
      if (starCount === quota) {
        indices.forEach(i => { if (state[i] === CELL.NONE) state[i] = CELL.DOT; });
      }
    });

    // boardIdx: null (every board), one board, or an array of boards.
    const regions = this._getRegionsContaining(idx)
      .filter(r => boardIdx === null || (Array.isArray(boardIdx) ? boardIdx.includes(r.boardIdx) : r.boardIdx === boardIdx));
    regions.forEach(reg => {
      const starCount = reg.indices.filter(i => state[i] === CELL.STAR).length;
      if (starCount === quota) {
        reg.indices.forEach(i => { if (state[i] === CELL.NONE) state[i] = CELL.DOT; });
      }
    });
  }

  // Uses the existing _enumerateUnitCompletions machinery to answer, for every unit,
  // "is there at least one way to solve you given the placements of stars currently on
  // the board?" -- i.e. can this row/column/region's remaining stars still be placed
  // somewhere, respecting non-adjacency AND every other unit's remaining capacity.
  // strong=true means a unit with zero valid completions (but still needing stars) is
  // a genuine contradiction, catching not just "no empty cells left" but also subtler
  // cases like a region whose only remaining candidates are jointly boxed in by other
  // rows/columns/regions that don't have room for them.
  //
  // Returns EVERY broken unit found (not just the first), so a candidate placement that
  // simultaneously breaks several rows/columns/regions surfaces all of them as separate,
  // independently valid reasons -- used by the lookahead hint rules so the player can
  // cycle through every one of them via the hint button, rather than only ever seeing
  // whichever happens to be checked first.
  //
  // `visibleBoardIdx`, when given, restricts every check (which units get scanned, and
  // what _enumerateUnitCompletions is allowed to reason about) to rows/columns and only
  // that one board's regions -- for the "single board" lookahead rules, which are meant
  // to only rely on information visible from one board.
  // For the all-boards lookahead hints: the smallest set of boards whose
  // regions are enough to see that `broken` breaks -- always including the
  // broken unit's own board, if it's a region. `sandboxForBoards(boards)`
  // rebuilds the hint's speculative state using only those boards' regions.
  // Tries every subset of the other boards, smallest first (boards per
  // puzzle are few, so this stays cheap). Falls back to every board.
  _boardsNeededForBreak(broken, sandboxForBoards) {
    const home = broken.boardIdx;
    const others = this.boardIndices.filter(b => b !== home);
    for (let k = 0; k <= others.length; k++) {
      for (const extra of this.getCombinations(others, k)) {
        const boards = home !== undefined ? [home, ...extra] : extra;
        if (boards.length === 0) continue;
        const state = sandboxForBoards(boards);
        const overQuota = broken.indices.filter(i => state[i] === CELL.STAR).length > this.starsPerGroup;
        if (overQuota || !this._unitHasValidCompletion(broken, this.starsPerGroup, state, boards)) return boards;
      }
    }
    return this.boardIndices;
  }

  // Hint-text suffix naming the boards a player needs to look at to see
  // why `broken` breaks, when that's more than one (see
  // _boardsNeededForBreak). Empty for the 'adjacency' break (no unit).
  _boardsNeededNote(broken, sandboxForBoards) {
    if (broken.type === 'adjacency') return '';
    const needed = this._boardsNeededForBreak(broken, sandboxForBoards);
    if (needed.length <= 1) return '';
    const home = broken.boardIdx;
    return home !== undefined
      ? ` You also need to look at ${this._describeBoards(needed.filter(b => b !== home))} to see why.`
      : ` You need to look at ${this._describeBoards(needed)} to see why.`;
  }

  _findAllBrokenUnits(state, visibleBoardIdx = null) {
    const quota = this.starsPerGroup;
    const units = visibleBoardIdx === null
      ? this.units
      : this.units.filter(u => u.boardIdx === undefined || u.boardIdx === visibleBoardIdx);

    const broken = [];

    for (const unit of units) {
      if (!this._unitHasValidCompletion(unit, quota, state, visibleBoardIdx)) {
        broken.push({ type: this._unitKind(unit), label: unit.label, indices: unit.indices, boardIdx: unit.boardIdx });
      }
    }

    // _enumerateUnitCompletions returns null once a unit is already at quota, so it
    // doesn't itself catch a unit that's gone OVER quota -- check that separately.
    for (const unit of units) {
      const starCount = unit.indices.filter(i => state[i] === CELL.STAR).length;
      if (starCount > quota) {
        broken.push({ type: this._unitKind(unit), label: unit.label, indices: unit.indices, boardIdx: unit.boardIdx });
      }
    }

    // One adjacency violation is enough to report; there's no useful per-unit breakdown
    // to enumerate further here (unlike rows/columns/regions, "adjacency" isn't a unit
    // players can be shown a bounded set of cells for in the same way).
    for (let i = 0; i < state.length; i++) {
      if (state[i] === CELL.STAR) {
        if (this.getNeighbors(i).some(nb => state[nb] === CELL.STAR)) {
          broken.push({ type: 'adjacency', label: 'adjacency', indices: [] });
          break;
        }
      }
    }

    return broken;
  }

  // Convenience wrapper: just the first broken unit found (or null), for callers that
  // only need to know whether something's broken, not every reason why.
  _findBrokenUnit(state, visibleBoardIdx = null) {
    return this._findAllBrokenUnits(state, visibleBoardIdx)[0] ?? null;
  }

  _isBoardBroken(state, visibleBoardIdx = null) {
    const quota = this.starsPerGroup;
    const units = visibleBoardIdx === null
      ? this.units
      : this.units.filter(u => u.boardIdx === undefined || u.boardIdx === visibleBoardIdx);

    for (const unit of units) {
      if (!this._unitHasValidCompletion(unit, quota, state, visibleBoardIdx)) return true;
    }
    for (const unit of units) {
      const starCount = unit.indices.filter(i => state[i] === CELL.STAR).length;
      if (starCount > quota) return true;
    }
    for (let i = 0; i < state.length; i++) {
      if (state[i] === CELL.STAR) {
        if (this.getNeighbors(i).some(nb => state[nb] === CELL.STAR)) return true;
      }
    }
    return false;
  }

  // --- Symmetry detection ---

  // Checks whether board B's region layout is exactly what you'd get by applying
  // `transformFn` to board A's region layout -- the pairwise primitive behind every
  // "these two boards are reflections/rotations of each other" symmetry check.
  //
  // Single O(n^2) pass building a labelA -> labelB map, rather than an
  // O(n^4) scan over every cell PAIR: each cell i contributes one mapping,
  // regionsA[i] -> regionsB[transformFn(i)], and a conflict (the same
  // A-label already mapped to a different B-label) is exactly the old
  // pairwise check's failure, for the pair (i, that earlier cell). The
  // reverse failure mode -- two different A-labels both mapping to the
  // same B-label -- can't happen without also tripping a conflict:
  // transformFn is a bijection on the full n*n grid (an involution here),
  // so a well-defined (conflict-free) function built this way is
  // automatically onto every B-label that appears -- and a function
  // between finite sets of equal size is injective iff it's onto
  // (pigeonhole; both boards always have the same number of distinct
  // labels, since they're both full partitions of the same n*n grid).
  //
  // Void cells ('*') must map to void cells specifically, checked
  // separately from the general label-map consistency above -- a
  // REGIONLESS board only ever has TWO labels ('*' and its one region
  // id), so a mask that's the COMPLEMENT of its own mirror image
  // (void(mirror(i)) === !void(i) for every i) maps '*'->region and
  // region->'*' just as consistently as a genuinely symmetric board maps
  // each label to itself; the label-map check alone can't tell "swapped"
  // from "identical" apart. Complement symmetry does NOT imply the
  // solution is transform-invariant (unlike true symmetry, which does --
  // see this function's callers), so without this check a complement-
  // symmetric regionless board would be wrongly treated as symmetric,
  // and hintRotation180Fill/hintMainDiagonalFill/hintAntiDiagonalFill
  // would copy a star to its transformed counterpart based on a symmetry
  // that isn't really there -- a soundness bug, not just a missed
  // optimization. Matches engine.py's _check_pairwise_symmetry, which
  // needed the identical fix.
  _regionsAreTransformPartners(regionsA, regionsB, transformFn) {
    const total = this.n * this.n;
    const labelMap = new Map();
    for (let i = 0; i < total; i++) {
      const srcLabel = regionsA[i];
      const dstLabel = regionsB[transformFn(i)];
      if ((srcLabel === '*') !== (dstLabel === '*')) return false;
      const existing = labelMap.get(srcLabel);
      if (existing === undefined) {
        labelMap.set(srcLabel, dstLabel);
      } else if (existing !== dstLabel) {
        return false;
      }
    }
    return true;
  }

  // True when every board can be accounted for under `transformFn` -- each board either
  // paired off with exactly one OTHER board whose region layout it becomes under the
  // transform, or (board count needn't be even for this) left paired with ITSELF, when
  // it's internally symmetric under the same transform. Applying the transform to the
  // whole multi-board puzzle then just permutes boards among themselves this way
  // (partner <-> partner, self-symmetric boards fixed in place) while leaving the
  // overall constraint set -- rows, columns, and every board's regions -- unchanged as
  // a set, so the (unique) solution must itself be invariant under the transform,
  // self-symmetric boards included.
  //
  // This used to require an even board count, treating "some boards pair up, others are
  // internally symmetric" as if it needed separate handling from "every board pairs up"
  // (this function, even count only) or "every board is internally symmetric"
  // (_computeInternalDiagonalSymmetry / _computeInternalRotation180, any count) -- two
  // different all-or-nothing checks, OR'd together by callers (still true today --
  // harmless, since this function is now a strict superset of the internal-only check,
  // but kept for clarity/documentation of intent). But `transformFn` is always an
  // involution here (diagonal reflection or 180° rotation: applying it twice is the
  // identity), so any permutation of the boards it could possibly induce decomposes into
  // only fixed points (self-paired) and 2-cycles (real partners) -- there's no other
  // shape a valid assignment could take. So "some self-paired, some real partners" isn't
  // a third case to reason about separately, it's the fully general one, and it works
  // for any board count, including odd ones: e.g. 3 boards where two are 180° partners
  // and the third has its own internal 180° symmetry forces the same conclusion (the
  // solution must be 180°-invariant) that a pure 4-board partner-only or 3-board
  // all-internal case would.
  //
  // This subsumes the old "exactly two boards, and they're partners" check: with two
  // boards there's only one possible pairing, so it's a strict generalization to any
  // board count where a valid (self-pairs-allowed) matching exists (not necessarily
  // board[i] paired with board[i+1] -- any perfect matching works, e.g. board1<->board3,
  // board2 self-paired, board4<->board5).
  //
  // `transformFn` being an involution also makes "A is B's transform-partner" (including
  // A is A's own) a symmetric relation -- so this reduces to a perfect-matching-with-
  // self-loops existence check over the "is a transform-partner of" graph.
  _isBoardSymmetric(transformFn) {
    const numBoards = this.game.regions.length;
    if (numBoards === 0) return false;

    const selfPaired = this.game.regions.map((r, i) =>
      this._regionsAreTransformPartners(r, r, transformFn)
    );
    const partners = Array.from({ length: numBoards }, () => new Array(numBoards).fill(false));
    for (let i = 0; i < numBoards; i++) {
      for (let j = i + 1; j < numBoards; j++) {
        if (this._regionsAreTransformPartners(this.game.regions[i], this.game.regions[j], transformFn)) {
          partners[i][j] = partners[j][i] = true;
        }
      }
    }

    const used = new Array(numBoards).fill(false);
    const findMatching = () => {
      const i = used.indexOf(false);
      if (i === -1) return true;
      used[i] = true;
      if (selfPaired[i] && findMatching()) return true;
      for (let j = i + 1; j < numBoards; j++) {
        if (!used[j] && partners[i][j]) {
          used[j] = true;
          if (findMatching()) return true;
          used[j] = false;
        }
      }
      used[i] = false;
      return false;
    };

    return findMatching();
  }

  // Same O(n^2) label-map approach as _regionsAreTransformPartners, applied
  // to one board against itself (src and dst are the same region string).
  // Needs the identical void-must-map-to-void check that function has --
  // see its own comment for why a regionless board's complement-symmetric
  // mask would otherwise be wrongly detected as truly symmetric here too.
  _computeInternalDiagonalSymmetry(mirrorFn) {
    const total = this.n * this.n;
    for (const r of this.game.regions) {
      const labelMap = new Map();
      for (let i = 0; i < total; i++) {
        const srcLabel = r[i];
        const dstLabel = r[mirrorFn(i)];
        if ((srcLabel === '*') !== (dstLabel === '*')) return false;
        const existing = labelMap.get(srcLabel);
        if (existing === undefined) {
          labelMap.set(srcLabel, dstLabel);
        } else if (existing !== dstLabel) {
          return false;
        }
      }
    }
    return true;
  }

  _computeInternalRotation180() {
    const total = this.n * this.n;
    return this._computeInternalDiagonalSymmetry(i => total - 1 - i);
  }

  _computeCrossboardRotation180() {
    const total = this.n * this.n;
    return this._isBoardSymmetric(i => total - 1 - i);
  }
}
