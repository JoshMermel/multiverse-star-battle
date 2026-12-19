import { CELL, HINT_COLOR } from './constants.js';

// 2★+ rules built on enumerating how a row, column or region can be completed:
// forced placements, region/line quota fills and partitions (within and across
// boards), and completions that satisfy another unit. Part of the 2★+ rule
// family; see solver-rules-multi.js, which applies this and holds the rule list.
export function applyMultiStarLineRules(PuzzleSolver) {
  const p = PuzzleSolver.prototype;

  // --- 2★/3★-specific rules ---
  // These rely on enumerating every valid way to complete a still-unsatisfied unit's
  // stars (respecting non-adjacency), which is only cheap enough to brute-force through
  // 3★ (i.e. at most 3 stars still needed per unit). See _enumerateUnitCompletions and
  // _unitCompletionsByLevel for the weak/intermediate/strong levels this enumeration is
  // shared across: weak only rules out completions that touch each other or an existing
  // star; strong also rules out completions that would overload some other
  // row/column/region; intermediate is strong restricted to one board's units at a time.

  // Rule (2★/3★): For a row/column/region with missing stars, enumerate every valid
  // way to place its starsPerGroup non-touching stars, then asks one unified
  // question of every candidate cell, inside the unit or just outside it: is placing
  // a star THERE incompatible with every one of those valid placements?
  //  - Inside the unit: a cell absent from some placement is incompatible with it,
  //    since starring it in addition to that placement would overfill the unit's
  //    quota.
  //  - Just outside the unit (any cell touching one of its cells): a cell is
  //    incompatible with a placement if it's adjacent (including diagonally) to one
  //    of that placement's stars.
  // If EVERY valid placement is incompatible with starring a given cell, that cell
  // must be a dot -- whichever placement turns out to be real, a star there
  // couldn't coexist with it. Symmetrically, a cell INSIDE the unit that's present
  // in every placement must itself be a star: a dot there would leave no valid way
  // to fill the unit at all. (Outside cells have no such "forced star" case -- a dot
  // outside never conflicts with completing the unit.)
  //
  // This one test covers what used to be two separate rules -- one for cells inside
  // the unit, one for cells outside it -- since both ask the same question, just of
  // different cells. It also renders as a single combined hint: a player doesn't
  // need to know whether a given marked cell is forced by the overfill argument or
  // the touching argument, just that a star can't go there.
  p.hintUnitPlacementForced = function (level = 'strong', filterCondition = null) {
    // 'all_stars'/'any_star' only ever look at forcedStars (see below), so skip the
    // dot-side enumeration entirely for those -- same cost as before this rule
    // absorbed the outside-cell case.
    const wantsDots = filterCondition !== 'all_stars' && filterCondition !== 'any_star';

    const candidates = [];
    for (const unit of this.units) {
      const stars = unit.indices.filter(i => this.vState(i) === CELL.STAR);
      const needed = this.starsPerGroup - stars.length;
      if (needed <= 0) continue;

      const rawCompletionSets = this._unitCompletionsByLevel(unit, level);
      const scopes = level === 'intermediate'
        ? (unit.boardIdx !== undefined ? [unit.boardIdx] : this.boardIndices)
        : [unit.boardIdx];

      const unitSet = new Set(unit.indices);
      const avail = unit.indices.filter(i => this.vState(i) === CELL.NONE);
      const outside = new Set();
      if (wantsDots) {
        // Cells just outside the unit: touching one of its cells, not
        // already decided, and not themselves part of the unit.
        for (const cell of unit.indices) {
          for (const nb of this.getNeighbors(cell)) {
            if (!unitSet.has(nb) && this.vState(nb) === CELL.NONE) outside.add(nb);
          }
        }
      }
      const starIncompatible = (cell, combo) =>
        unitSet.has(cell) ? !combo.includes(cell) : combo.some(s => this._cellsAdjacent(s, cell));

      const seenStars = new Set();
      const seenDots = new Set();

      rawCompletionSets.forEach((combos, scopeIdx) => {
        if (combos === null || combos.length === 0) return;
        const scopeBoardIdx = scopes[scopeIdx];

        let forcedStars = avail.filter(cell => combos.every(combo => combo.includes(cell)));
        let forcedDots = wantsDots
          ? [...avail, ...outside].filter(cell => combos.every(combo => starIncompatible(cell, combo)))
          : [];

        if (filterCondition === 'all_stars') {
          if (forcedStars.length !== needed) forcedStars = [];
        } else if (filterCondition === 'any_star') {
          if (forcedStars.length === 0 || forcedStars.length === needed) forcedStars = [];
        } else if (filterCondition === 'dots') {
          forcedStars = [];
        }

        if (forcedStars.length > 0) {
          const starKey = forcedStars.join(',');
          if (seenStars.has(starKey)) forcedStars = [];
          else seenStars.add(starKey);
        }
        if (forcedDots.length > 0) {
          const dotKey = forcedDots.join(',');
          if (seenDots.has(dotKey)) forcedDots = [];
          else seenDots.add(dotKey);
        }

        if (forcedStars.length > 0 || forcedDots.length > 0) {
          candidates.push({ unit, forcedStars, forcedDots, scopeBoardIdx });
        }
      });
    }
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => a.unit.indices[0] - b.unit.indices[0]);

    // Weak reasons about the unit alone; the other levels say what else they
    // took into account.
    const lead = this._levelLead(level);
    const hints = [];
    for (const { unit, forcedStars, forcedDots, scopeBoardIdx } of candidates) {
      const subject = lead ? this._unitRef(unit) : this._unitRefCap(unit);
      const remNeeded = this.starsPerGroup - unit.indices.filter(i => this.vState(i) === CELL.STAR).length;
      const remStarsPhrase = remNeeded === 1 ? 'its remaining star' : 'its remaining stars';
      const hintBoardIdx = level === 'strong' && this.boardIndices.length > 1
        ? undefined
        : (level === 'intermediate' ? scopeBoardIdx : unit.boardIdx);
      const regionOutlines = level === 'intermediate' && unit.boardIdx === undefined && scopeBoardIdx !== undefined
        ? [{ indices: unit.indices, color: 'blue', boardIdx: scopeBoardIdx }]
        : this._outlineEntriesFor(unit, 'blue');

      if (forcedStars.length > 0) {
        hints.push({
          description: `${lead}${subject} cannot fit ${remStarsPhrase} unless the marked ${forcedStars.length === 1 ? 'cell holds a star' : 'cells all hold stars'}.`,
          highlights: [],
          marks: forcedStars.map(idx => ({ idx, color: HINT_COLOR.TARGET_STAR })),
          boardIdx: hintBoardIdx,
          // Outline the unit's own full shape/boundary -- coexists fine
          // with the forcedStars marks above, which are a separate visual
          // layer (a cell mark, not a highlight fill).
          regionOutlines,
          observation: this._unitObservation(unit),
        });
      }
      // One combined hint for every forced dot this unit produces, inside or
      // outside its own cells -- a player doesn't need to know WHICH of the
      // two mechanisms applies to which marked cell, just that a star can't
      // go there.
      if (forcedDots.length > 0) {
        hints.push({
          description: `${lead}${subject} cannot fit ${remStarsPhrase} if a star goes at ${forcedDots.length === 1 ? 'the marked cell' : 'any of the marked cells'}.`,
          highlights: [],
          marks: forcedDots.map(idx => ({ idx, color: HINT_COLOR.TARGET })),
          boardIdx: hintBoardIdx,
          // Same reasoning as the forced-star branch above -- forcedDots
          // can additionally include cells OUTSIDE the unit (the
          // "touching" case), which the outline naturally excludes since
          // it's only ever built from unit.indices.
          regionOutlines,
          observation: this._unitObservation(unit),
        });
      }
    }
    return hints;
  };

  // -- Region/line quota fill (2★+) --------------------------------------------
  //
  // A more powerful generalization of the "Rule of Clumps" (region/line-split,
  // Python's rules_multi_star.py -- not currently ported to JS): instead of the
  // cheap "remainder capped at m stars" heuristic, this asks
  // _unitCompletionsByLevel's full placement enumeration directly: across EVERY
  // valid way to place a region's remaining stars, how many of them are
  // guaranteed to land in a given row/column, no matter which valid placement
  // turns out to be real? E.g. a region shaped like [(0,0),(0,1),(0,2),(1,0),
  // (2,0)] with 1 star left has multiple valid placements, but every one of
  // them puts a star somewhere in row 0 AND somewhere in column A -- so this
  // region is worth "at least 1" to each of those lines, even though it isn't
  // confined to either one (unlike _hintMultiRegionsTrappedInUnits below, which
  // requires full confinement).
  //
  // A row/column's own quota need is met once enough of these per-region
  // guarantees (found on ONE board's own regions -- this reasoning is
  // deliberately single-board only, never combining regions across boards) add
  // up to exactly what's left. Regions are a strict partition of the board, so
  // distinct regions' guarantees about the same line never double count -- any
  // subset of them sums safely. Once some subset sums to exactly the line's
  // remaining need, every other empty cell in that line (i.e. in regions NOT in
  // that subset) must be a dot: the true solution already has nothing left over
  // for them. (Cells from a CHOSEN region beyond its own counted guarantee stay
  // untouched -- we know the count, not which of the region's cells in the line
  // realizes it.) Python port: rules_multi_star.py's matching section.
  //
  // At 'weak' (Medium), this whole family -- quota fill, partition forced,
  // and partition trap below -- is restricted to lines that need EXACTLY
  // one more star. Summing several regions' guarantees to hit a line's
  // quota is a genuinely harder skill than reading off one region's own
  // guarantee, so that combinatorial step (needed >= 2) is reserved for
  // 'intermediate'/'strong' (Hard/Expert), where it's the whole point.

  // Every region, on any board, PROVEN (at the given _unitCompletionsByLevel
  // level) to place at least k >= 1 of its remaining stars in a given
  // row/column, regardless of which of its own valid completions turns out to
  // be real. Returns a Map keyed by `row:r` / `col:c` -> [{ boardIdx, k, unit }].
  p._regionLineGuarantees = function (level) {
    return this._cachedOnState(`regionLineGuarantees_${level}`, () => this._regionLineGuaranteesImpl(level));
  };

  p._regionLineGuaranteesImpl = function (level) {
    const result = new Map();
    for (const unit of this.units) {
      if (unit.boardIdx === undefined) continue; // rows/columns aren't a source here, only regions

      const completionSets = this._unitCompletionsByLevel(unit, level)
        .filter(combos => combos !== null && combos.length > 0);
      if (completionSets.length === 0) continue;
      // Regions always resolve to exactly one scope (see _unitCompletionsByLevel:
      // a region's boardIdx is never undefined, so 'intermediate' also collapses
      // to a single scope).
      const combos = completionSets[0];

      const rowsTouched = new Set(), colsTouched = new Set();
      for (const combo of combos) {
        for (const cell of combo) {
          rowsTouched.add(Math.floor(cell / this.n));
          colsTouched.add(cell % this.n);
        }
      }

      for (const r of rowsTouched) {
        let k = Infinity;
        for (const combo of combos) {
          let count = 0;
          for (const cell of combo) {
            if (Math.floor(cell / this.n) === r) count++;
          }
          if (count < k) {
            k = count;
            if (k === 0) break;
          }
        }
        if (k >= 1 && k !== Infinity) {
          const key = `row:${r}`;
          if (!result.has(key)) result.set(key, []);
          result.get(key).push({ boardIdx: unit.boardIdx, k, unit });
        }
      }
      for (const c of colsTouched) {
        let k = Infinity;
        for (const combo of combos) {
          let count = 0;
          for (const cell of combo) {
            if (cell % this.n === c) count++;
          }
          if (count < k) {
            k = count;
            if (k === 0) break;
          }
        }
        if (k >= 1 && k !== Infinity) {
          const key = `col:${c}`;
          if (!result.has(key)) result.set(key, []);
          result.get(key).push({ boardIdx: unit.boardIdx, k, unit });
        }
      }
    }
    return result;
  };

  // Backtracking search for a sublist of `items` (each { k, ... }) whose k's
  // sum EXACTLY to target. Unlike the Tiles rules' disjoint-combo search
  // (which needs exactly Q groups of weight 1 each), a region's guarantee can
  // be worth more than 1, so this is a general subset-sum search -- still
  // cheap since the candidate list is just the regions touching one line on
  // one board (at most n of them).
  p._findSubsetSumCombo = function (items, target) {
    const backtrack = (i, remaining, chosen) => {
      if (remaining === 0) return chosen.slice();
      if (i >= items.length || remaining < 0) return null;
      if (items[i].k <= remaining) {
        chosen.push(items[i]);
        const result = backtrack(i + 1, remaining - items[i].k, chosen);
        if (result) return result;
        chosen.pop();
      }
      return backtrack(i + 1, remaining, chosen);
    };
    return backtrack(0, target, []);
  };

  p.hintRegionLineQuotaFill = function (level) {
    const guarantees = this._regionLineGuarantees(level);
    const candidates = [];

    for (const [key, entries] of guarantees) {
      const [kind, idxStr] = key.split(':');
      const lineIdx = Number(idxStr);
      const lineIndices = kind === 'row' ? this.axisIndices.Row[lineIdx] : this.axisIndices.Column[lineIdx];

      const stars = lineIndices.filter(i => this.vState(i) === CELL.STAR).length;
      const needed = this.starsPerGroup - stars;
      if (needed <= 0) continue;
      // At 'weak' (Medium), only bite off the easy case: the line needs
      // exactly one more star, so there's nothing to sum -- a single
      // region's own guarantee already settles it. Multi-region subset-sum
      // matches (needed >= 2) stay reserved for intermediate/strong
      // (Hard/Expert), where combining several regions' guarantees is the
      // whole point.
      if (level === 'weak' && needed !== 1) continue;
      const avail = lineIndices.filter(i => this.vState(i) === CELL.NONE);
      if (avail.length === 0) continue;

      // Never cross-board: group candidate regions by board and search each
      // board's regions independently.
      const byBoard = new Map();
      for (const entry of entries) {
        if (!byBoard.has(entry.boardIdx)) byBoard.set(entry.boardIdx, []);
        byBoard.get(entry.boardIdx).push(entry);
      }

      for (const [boardIdx, boardEntries] of byBoard) {
        const combo = this._findSubsetSumCombo(boardEntries, needed);
        if (!combo) continue;

        const covered = new Set(combo.flatMap(e => e.unit.indices));
        const targets = avail.filter(i => !covered.has(i));
        if (targets.length === 0) continue;

        // Point at the line by its outline color, not a row number/column
        // letter -- axis labels are an optional setting (see renderer.js's
        // renderBoard), so "Row 5"/"Column C" would be meaningless to a
        // player with them off. The amber outline is drawn either way, so
        // it's the one identifier every player actually has. Matches
        // --line-highlight-amber (reused by .region-outline-amber) -- keep
        // this word in sync if that color ever changes.
        // One outline color per matched region (a lone region is plain
        // blue), so adjacent regions don't merge into one blob.
        const colors = this._comboOutlineColors(combo.map(e => e.unit));

        candidates.push({
          boardIdx: level === 'strong' && this.boardIndices.length > 1 ? undefined : boardIdx,
          description: `${this._cap(this._lineName(kind, lineIdx))} (amber-outlined) still needs ${needed} star${needed === 1 ? '' : 's'}. `
            + this._withLead(this._levelLead(level), `The ${this._colorsPhrase(colors)} always put${combo.length === 1 ? 's' : ''} at least ${needed} there — so ${this._lineName(kind, lineIdx)} cannot hold a star anywhere else.`),
          highlights: [],
          marks: targets.map(idx => ({ idx, color: HINT_COLOR.TARGET })),
          // Outline the matched regions (each in its own color) instead of filling their
          // cells -- all on this same boardIdx by construction ("Never
          // cross-board" above) -- plus the line itself (amber), replacing
          // the older rectangular lineHighlight band with the same outline
          // mechanism. Always single-board like the old lineHighlight, not
          // _outlineEntriesFor's every-board default.
          regionOutlines: [
            ...combo.map(({ unit }, i) => ({ indices: unit.indices, color: colors[i], boardIdx })),
            { indices: lineIndices, color: 'amber', boardIdx, inset: true },
          ],
        });
      }
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => a.marks[0].idx - b.marks[0].idx);
    return candidates;
  };

  // -- Region/line partition trap (2★+) --------------------------------------------
  //
  // A sibling of hintRegionLineQuotaFill above, built on the same per-region,
  // per-line completion tally. That rule splits a region's remaining cells
  // into "in this row/column" and "everywhere else", and asks how many
  // stars are guaranteed on the IN side (to fill the line's own quota).
  // This rule asks the same split's question about EITHER side on its
  // own: whenever a region's cells on one side of that split (in the line,
  // or outside it -- both are checked) are proven to hold at least m >= 1
  // of the region's stars, no matter which valid completion turns out to
  // be real, any candidate cell (anywhere on the board) that's adjacent to
  // EVERY cell on that side can't be a star: whichever of them ends up
  // holding the guarantee, that candidate would be touching it. m doesn't
  // need to equal the number of cells on that side for this to be useful
  // -- e.g. 3 cells guaranteed to jointly hold only 1 star still traps any
  // cell touching all 3, even without knowing which one it'll be.
  //
  // Concretely, per region/line pair, from the same per-combo tally:
  //  - IN-line guarantee: minInLine = MIN over combos of (cells in the
  //    line) -- the same k _regionLineGuaranteesImpl computes.
  //  - OUT-of-line guarantee: needed - maxInLine, where maxInLine = MAX
  //    over combos of (cells in the line) -- the complement, since a
  //    completion placing `count` in the line places (needed - count)
  //    outside it, so the guaranteed-outside minimum is needed minus the
  //    guaranteed-inside MAXIMUM.
  // Both are independent, valid "at least m stars among this fixed cell
  // set" facts, so both get the same touches-all-of-them-is-a-dot check.

  // Every region/line/side triple, on any board, where the region is
  // PROVEN to place at least `guarantee` >= 1 of its remaining stars among
  // a fixed set of its own cells (`groupCells`) -- either every cell it
  // has in that row/column ('inside'), or every cell it has outside it
  // ('outside'). Returns an array of
  // { boardIdx, lineKind, lineIdx, side, groupCells, guarantee }.
  p._regionLinePartitionGuarantees = function (level) {
    return this._cachedOnState(`regionLinePartitionGuarantees_${level}`, () => this._regionLinePartitionGuaranteesImpl(level));
  };

  p._regionLinePartitionGuaranteesImpl = function (level) {
    const result = [];
    for (const unit of this.units) {
      if (unit.boardIdx === undefined) continue; // rows/columns aren't a source here, only regions

      const completionSets = this._unitCompletionsByLevel(unit, level)
        .filter(combos => combos !== null && combos.length > 0);
      if (completionSets.length === 0) continue;
      // Regions always resolve to exactly one scope (see _unitCompletionsByLevel).
      const combos = completionSets[0];
      const needed = combos[0].length;

      const rowsTouched = new Set(), colsTouched = new Set();
      for (const combo of combos) {
        for (const cell of combo) {
          rowsTouched.add(Math.floor(cell / this.n));
          colsTouched.add(cell % this.n);
        }
      }

      const avail = unit.indices.filter(i => this.vState(i) === CELL.NONE);

      const tryLine = (lineKind, lineIdx, inLine) => {
        // Same 'weak' (Medium) restriction as hintRegionLineQuotaFill/
        // hintRegionLinePartitionForced -- see hintRegionLineQuotaFill's
        // comment. This rule doesn't do its own subset-sum match, but it's
        // still keyed to a row/column, so it gets the same easy-case-only
        // gate: only reason about lines that need exactly one more star.
        if (level === 'weak') {
          const lineIndices = lineKind === 'row' ? this.axisIndices.Row[lineIdx] : this.axisIndices.Column[lineIdx];
          const lineStars = lineIndices.filter(i => this.vState(i) === CELL.STAR).length;
          if (this.starsPerGroup - lineStars !== 1) return;
        }
        let minInLine = Infinity;
        let maxInLine = -1;
        for (const combo of combos) {
          let count = 0;
          for (const cell of combo) {
            if (inLine(cell)) count++;
          }
          if (count < minInLine) minInLine = count;
          if (count > maxInLine) maxInLine = count;
        }

        if (minInLine >= 1) {
          const insideCells = avail.filter(inLine);
          if (insideCells.length > 0) {
            result.push({ boardIdx: unit.boardIdx, lineKind, lineIdx, side: 'inside', groupCells: insideCells, guarantee: minInLine });
          }
        }

        const g = needed - maxInLine;
        if (g >= 1) {
          const outsideCells = avail.filter(i => !inLine(i));
          // Should be impossible (g >= 1 means every completion leaves at
          // least one of its own cells outside the line) but guard anyway.
          if (outsideCells.length > 0) {
            result.push({ boardIdx: unit.boardIdx, lineKind, lineIdx, side: 'outside', groupCells: outsideCells, guarantee: g });
          }
        }
      };

      for (const r of rowsTouched) tryLine('row', r, cell => Math.floor(cell / this.n) === r);
      for (const c of colsTouched) tryLine('col', c, cell => cell % this.n === c);
    }
    return result;
  };

  p.hintRegionLinePartitionTrapped = function (level) {
    const partitions = this._regionLinePartitionGuarantees(level);
    const candidates = [];

    for (const { boardIdx, lineKind, lineIdx, side, groupCells, guarantee } of partitions) {
      const groupSet = new Set(groupCells);

      for (let i = 0; i < this.n * this.n; i++) {
        if (this.vState(i) !== CELL.NONE) continue;
        if (groupSet.has(i)) continue;
        if (!groupCells.every(cell => this._cellsAdjacent(i, cell))) continue;
        candidates.push({ boardIdx, lineKind, lineIdx, side, groupCells, guarantee, target: i });
      }
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => a.target - b.target);

    return candidates.map(({ boardIdx, lineKind, lineIdx, side, groupCells, guarantee, target }) => {
      const sideWord = side === 'inside' ? 'inside' : 'outside';
      const lineIndices = lineKind === 'row' ? this.axisIndices.Row[lineIdx] : this.axisIndices.Column[lineIdx];

      return {
        boardIdx: level === 'strong' && this.boardIndices.length > 1 ? undefined : boardIdx,
        description: this._withLead(this._levelLead(level), `At least ${guarantee} star${guarantee === 1 ? '' : 's'} from the blue-outlined cells ${guarantee === 1 ? 'falls' : 'fall'} ${sideWord} ${this._lineName(lineKind, lineIdx)} (amber-outlined), and the marked cell touches all of them.`),
        highlights: [],
        marks: [{ idx: target, color: HINT_COLOR.TARGET }],
        // Outline this region-slice (the part of one region on one side of
        // the line split) instead of filling its cells -- not a full
        // region shape, but still a real geometric fact -- plus the line
        // itself (amber), replacing the older rectangular lineHighlight
        // band with the same outline mechanism. Always single-board like
        // the old lineHighlight, not _outlineEntriesFor's every-board
        // default.
        regionOutlines: [
          { indices: groupCells, color: 'blue', boardIdx },
          { indices: lineIndices, color: 'amber', boardIdx, inset: true },
        ],
      };
    });
  };

  // -- Region/line partition forced star (2★+) -------------------------------------
  //
  // A second sibling reasoning off the same per-region guarantees
  // hintRegionLineQuotaFill computes (_regionLineGuarantees /
  // _findSubsetSumCombo), but drawing a different conclusion from the same
  // successful subset-sum match: hintRegionLineQuotaFill uses it to dot
  // every OTHER cell in the line, since the matched regions' guarantees
  // already account for the line's whole remaining need. This rule notices
  // something else that same match implies: since the matched regions' k's
  // already sum EXACTLY to the line's need, none of them can contribute
  // MORE than its own guaranteed k -- that would overshoot the line's
  // actual quota, which is impossible. So each matched region's in-line
  // count is pinned to EXACTLY k, not just "at least k". That pins its
  // remainder too (its own total need minus k), on BOTH sides of the split
  // -- letting each side be reasoned about as its own small local placement
  // problem: how many ways are there to fit exactly that many non-touching
  // stars among just those cells? If every local arrangement agrees on
  // some cell, that cell must be a star. E.g. a "rest" shaped like a
  // P-pentomino needing 2 non-touching stars might only have a couple of
  // valid 2-cell arrangements, all of which happen to include one specific
  // cell.
  //
  // Why ignoring the rest of the board (no capacity checks, no reasoning
  // about which cells the OTHER side's completion touches) is still sound:
  // the true realized arrangement on a side must itself be one of the
  // valid LOCAL ones (adjacency is the only thing that can ever disqualify
  // it), so it's necessarily a MEMBER of the set _forcedCellsInGroup
  // enumerates -- a cell common to that whole (possibly larger, since it
  // ignores extra constraints the true arrangement also happens to
  // satisfy) set is common to the true arrangement too. Same principle as
  // 'weak' mode in _enumerateUnitCompletions.

  // Every cell in `cells` that appears in EVERY valid way to choose `k`
  // mutually non-touching cells from `cells` alone (also not touching any
  // of `existingStars`). Returns [] if there's no valid arrangement, or if
  // the valid arrangements don't all agree on any cell.
  p._forcedCellsInGroup = function (cells, k, existingStars) {
    const candidates = cells.filter(c => !existingStars.some(s => this._cellsAdjacent(s, c)));
    if (k <= 0 || candidates.length < k) return [];

    // Find one valid k-subset of `pool` (short-circuiting immediately).
    const findOne = (pool) => {
      if (pool.length < k) return null;
      const chosen = [];
      const tryFrom = (start) => {
        if (chosen.length === k) return true;
        if (pool.length - start < k - chosen.length) return false;
        for (let i = start; i < pool.length; i++) {
          const cell = pool[i];
          if (chosen.some(c => this._cellsAdjacent(c, cell))) continue;
          chosen.push(cell);
          if (tryFrom(i + 1)) return true;
          chosen.pop();
        }
        return false;
      };
      return tryFrom(0) ? chosen : null;
    };

    const first = findOne(candidates);
    if (!first) return [];
    // A cell in `first` is forced iff no valid k-subset avoids it.
    const forced = [];
    for (const cell of first) {
      if (!findOne(candidates.filter(c => c !== cell))) forced.push(cell);
    }
    return forced;
  };

  // Outline colors for a region-line combo (hintRegionLinePartitionForced /
  // hintCrossBoardRegionLinePartitionForced): a single-region combo always
  // gets plain 'blue', matching every other region-outline hint. Once a
  // line's exact split depends on >1 region's guarantee summing together
  // (see the section comment above hintRegionLinePartitionForced), each
  // region gets its own color from the rest of the outline palette --
  // otherwise the "other" region(s) that make the exact-count claim true
  // would be invisible, which was the original bug report for this whole
  // rule family.
  const COMBO_OUTLINE_COLORS = ['blue', 'brown', 'cyan', 'pink'];
  p._comboOutlineColors = function (comboUnits) {
    return comboUnits.map((_, i) => COMBO_OUTLINE_COLORS[i % COMBO_OUTLINE_COLORS.length]);
  };

  // "blue-outlined region" / "blue- and brown-outlined regions" /
  // "blue-, brown-, and cyan-outlined regions" -- names every region in a
  // combo by its assigned outline color, for the multi-region phrasing
  // below.
  p._colorsPhrase = function (colors) {
    const noun = colors.length === 1 ? 'region' : 'regions';
    if (colors.length === 1) return `${colors[0]}-outlined ${noun}`;
    const allButLast = colors.slice(0, -1).map(c => `${c}-`).join(', ');
    const sep = colors.length === 2 ? ' and ' : ', and ';
    return `${allButLast}${sep}${colors[colors.length - 1]}-outlined ${noun}`;
  };

  // Cross-board variant of the above: names each region by color AND the
  // board it's on (matches the existing "the blue region (Board 1)"
  // convention from hintRegionAlgebra), since for a cross-board combo which
  // board a region lives on is itself part of the point.
  p._colorsPhraseWithBoards = function (comboUnits, colors) {
    const parts = comboUnits.map((u, i) => `${colors[i]}-outlined region (${this._describeBoards([u.boardIdx])})`);
    if (parts.length === 1) return parts[0];
    if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
    return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`;
  };

  // Every region/line/side triple, on any board, where a successful
  // regionLineQuotaFill-style subset-sum match pins the region's split to
  // an exact count and some specific cell is forced across every local
  // arrangement of that side's share. Returns an array of
  // { boardIdx, lineKind, lineIdx, side, groupCells, forcedCells }.
  p._regionLinePartitionForcedFacts = function (level) {
    return this._cachedOnState(`regionLinePartitionForcedFacts_${level}`, () => this._regionLinePartitionForcedFactsImpl(level));
  };

  p._regionLinePartitionForcedFactsImpl = function (level) {
    const guarantees = this._regionLineGuarantees(level);
    const result = [];

    for (const [key, entries] of guarantees) {
      const [kind, idxStr] = key.split(':');
      const lineIdx = Number(idxStr);
      const lineIndices = kind === 'row' ? this.axisIndices.Row[lineIdx] : this.axisIndices.Column[lineIdx];
      const inLine = kind === 'row'
        ? (cell => Math.floor(cell / this.n) === lineIdx)
        : (cell => cell % this.n === lineIdx);

      const stars = lineIndices.filter(i => this.vState(i) === CELL.STAR).length;
      const needed = this.starsPerGroup - stars;
      if (needed <= 0) continue;
      // Same 'weak' restriction as hintRegionLineQuotaFill -- see its
      // comment. A single region's own guarantee is all Medium should need.
      if (level === 'weak' && needed !== 1) continue;
      const avail = lineIndices.filter(i => this.vState(i) === CELL.NONE);
      if (avail.length === 0) continue;

      // Same board grouping as hintRegionLineQuotaFill -- never cross-board.
      const byBoard = new Map();
      for (const entry of entries) {
        if (!byBoard.has(entry.boardIdx)) byBoard.set(entry.boardIdx, []);
        byBoard.get(entry.boardIdx).push(entry);
      }

      for (const [boardIdx, boardEntries] of byBoard) {
        const combo = this._findSubsetSumCombo(boardEntries, needed);
        if (!combo) continue;
        // The full matched combo, carried on every fact pushed below (even
        // ones about just one region's own share) -- the "exactly k, not
        // just at least k" claim for ANY of these regions is only true
        // because the OTHER regions in this same combo cover the rest of
        // the line's need, so the hint needs to show all of them, not just
        // the one holding the marked cell.
        const comboUnits = combo.map(e => e.unit);

        // Every region in this matched combo is now pinned to EXACTLY its
        // own guaranteed k in this line (see the section comment above).
        for (const { unit, k } of combo) {
          const regionStars = unit.indices.filter(i => this.vState(i) === CELL.STAR).length;
          const regionNeeded = this.starsPerGroup - regionStars;
          const outsideCount = regionNeeded - k;

          const insideCells = unit.indices.filter(i => this.vState(i) === CELL.NONE && inLine(i));
          const outsideCells = unit.indices.filter(i => this.vState(i) === CELL.NONE && !inLine(i));
          const existingStars = unit.indices.filter(i => this.vState(i) === CELL.STAR);

          if (k >= 1) {
            const forced = this._forcedCellsInGroup(insideCells, k, existingStars);
            if (forced.length > 0) {
              result.push({ boardIdx, lineKind: kind, lineIdx, lineNeeded: needed, side: 'inside', regionIndices: unit.indices, comboUnits, forcedCells: forced, lineCount: k, restCount: outsideCount });
            }
          }
          if (outsideCount >= 1) {
            const forced = this._forcedCellsInGroup(outsideCells, outsideCount, existingStars);
            if (forced.length > 0) {
              result.push({ boardIdx, lineKind: kind, lineIdx, lineNeeded: needed, side: 'outside', regionIndices: unit.indices, comboUnits, forcedCells: forced, lineCount: k, restCount: outsideCount });
            }
          }
        }
      }
    }
    return result;
  };

  p.hintRegionLinePartitionForced = function (level) {
    const facts = this._regionLinePartitionForcedFacts(level);

    // A cell can end up forced via more than one fact (row and column
    // reasoning about the same region can coincide) -- dedupe by the exact
    // forced-cell set so it's shown once.
    const seen = new Map();
    for (const fact of facts) {
      const key = this._groupKey(fact.forcedCells);
      if (!seen.has(key)) seen.set(key, fact);
    }
    const candidates = [...seen.values()];
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => a.forcedCells[0] - b.forcedCells[0]);

    return candidates.map(({ boardIdx, lineKind, lineIdx, lineNeeded, side, regionIndices, comboUnits, forcedCells, lineCount, restCount }) => {
      const cellWord = forcedCells.length === 1 ? 'cell' : 'cells';
      const lineIndices = lineKind === 'row' ? this.axisIndices.Row[lineIdx] : this.axisIndices.Column[lineIdx];

      // One outline color per region in the matched combo (see
      // _comboOutlineColors) -- a single-region combo (the common case)
      // always resolves to plain 'blue', same as before this family
      // supported >1 region. `ownColor` is specifically the color of the
      // region this fact's marked cell(s) belong to, found by reference
      // (regionIndices IS comboUnits[i].indices, see
      // _regionLinePartitionForcedFactsImpl).
      const colors = this._comboOutlineColors(comboUnits);
      const ownColor = colors[comboUnits.findIndex(u => u.indices === regionIndices)];

      // "No matter how... always" names the actual justification for the
      // region's own exact-count claim -- it comes from checking every
      // valid way the region's remaining stars could be arranged (see
      // _regionLineGuarantees/_unitCompletionsByLevel), not something
      // visible from the shapes alone. Leading with a flat assertion here
      // read as unexplained; this at least tells the player WHAT kind of
      // fact it is (an exhaustive check), matching the phrasing
      // hintRegionLineQuotaFill already uses for the same kind of claim.
      //
      // When >1 region's guarantee was needed to pin this exact count (the
      // original bug report for this whole rule: two regions both forced
      // into a line, but only one ever shown), the description says so
      // explicitly and names every region by its outline color, instead of
      // asserting the "own region" claim as if it stood alone.
      const starsText = k => `${k} star${k === 1 ? '' : 's'}`;
      const allLineStars = lineNeeded === 2 ? 'both stars' : `all ${lineNeeded} stars`;
      const lineName = this._lineName(lineKind, lineIdx);
      const restText = side === 'outside' ? `, leaving ${starsText(restCount)} for the rest of the region` : '';
      const description = this._withLead(this._levelLead(level), comboUnits.length === 1
        ? `The ${ownColor}-outlined region puts exactly ${starsText(lineCount)} in ${lineName} (amber-outlined)${restText}, and every way to do that includes the marked ${cellWord}.`
        : `The ${this._colorsPhrase(colors)} supply ${allLineStars} ${lineName} (amber-outlined) still needs, so the ${ownColor}-outlined region puts exactly ${starsText(lineCount)} in ${lineName}${restText} — every way to do that includes the marked ${cellWord}.`);

      return {
        boardIdx: level === 'strong' && this.boardIndices.length > 1 ? undefined : boardIdx,
        description,
        highlights: [],
        marks: forcedCells.map(idx => ({ idx, color: HINT_COLOR.TARGET_STAR })),
        // Outline every region in the matched combo (not just the one
        // holding the marked cell) on its own color, plus the line itself
        // (amber). Each region's full shape is shown (not just its
        // in-line/out-of-line slice) so the player can see it genuinely
        // reaches into the amber line, at a glance -- the marked cell(s)
        // above are the actual, narrower claim. Always single-board like
        // the old lineHighlight, not _outlineEntriesFor's every-board
        // default. Deliberately NOT split or stepped-aside around the
        // overlap (tried both -- see commit history) -- the user was fine
        // with outlines overlapping; the real gaps were the text not
        // explaining the region's own guarantee, and (this rule's other
        // region(s), when >1 was involved) being invisible -- both fixed
        // above instead.
        regionOutlines: [
          ...comboUnits.map((u, i) => ({ indices: u.indices, color: colors[i], boardIdx })),
          { indices: lineIndices, color: 'amber', boardIdx, inset: true },
        ],
      };
    });
  };

  // -- Cross-board region/line quota fill + partition forced (Grandmaster, 2★+) -
  //
  // hintRegionLineQuotaFill and _regionLinePartitionForcedFactsImpl both
  // deliberately group a line's per-region guarantees BY BOARD before
  // subset-summing, and only ever search within one board's regions at a
  // time (see both functions' "Never cross-board" comments) -- the
  // same-board case is already sound and cheap, so there was no reason to
  // widen the search. This section adds the genuinely cross-board
  // generalization of that same subset-sum match: pool guarantees from
  // EVERY board for a line, and search for a combo that sums to the
  // line's need using regions from more than one board at once. E.g.
  // board 1's region A alone guarantees 1 star in the line, and board 2's
  // region K alone guarantees 1 star in the same line; individually
  // neither covers a needed=2 line, but together they do.
  //
  // This is only sound if the matched regions' remaining cells are
  // pairwise DISJOINT: boards share one physical grid, so a region on
  // board 1 and a region on board 2 can include the very same cell, and
  // summing guarantees across overlapping regions would double-count how
  // many distinct stars are actually still available -- the same concern
  // hintCrossBoardRegionPinnedMulti already handles for the
  // trapped-region-pin rule, via _areDisjoint (this is that same fix
  // applied to the subset-sum search directly, checked incrementally
  // during the backtracking search below). Also requires the winning
  // combo to span >= 2 distinct boards: an all-same-board match would
  // already have been found by the plain per-board hints above, so this
  // only exists to catch the genuinely cross-board case (mirrors
  // hintCrossBoardRegionPinnedMulti's own "boardsTouched < 2: already
  // covered elsewhere" guard).
  //
  // Only built on 'strong'-level guarantees: a region's own "at least k
  // in this line" fact is true regardless of which level computed it (a
  // weaker level just enumerates a superset of completions, so its k is
  // a safe -- if possibly looser -- lower bound), but 'strong' is the
  // level already used by the Expert-tier siblings this generalizes, and
  // cross-board combination is itself the expensive, deep reasoning step
  // that earns the Grandmaster tier -- there's no separate weak/
  // intermediate cross-board tier the way the per-region levels have.
  // Python port: rules_multi_star.py's matching section.

  // Like _findSubsetSumCombo, but `entries` are pooled from ALL boards
  // (the raw { boardIdx, k, unit } entries _regionLineGuarantees returns,
  // not grouped by board first), and a valid combo must additionally have
  // pairwise-disjoint index sets (checked incrementally via `used`) and
  // span at least 2 distinct boards (checked once a full-target combo is
  // found).
  p._findCrossBoardSubsetSumCombo = function (entries, target) {
    const backtrack = (i, remaining, chosen, used, boards) => {
      if (remaining === 0) return boards.size >= 2 ? chosen.slice() : null;
      if (i >= entries.length || remaining < 0) return null;
      const entry = entries[i];
      const unitIdxs = entry.unit.indices;
      const disjoint = unitIdxs.every(idx => !used.has(idx));
      if (entry.k <= remaining && disjoint) {
        chosen.push(entry);
        const result = backtrack(
          i + 1, remaining - entry.k, chosen,
          new Set([...used, ...unitIdxs]), new Set([...boards, entry.boardIdx]));
        if (result) return result;
        chosen.pop();
      }
      return backtrack(i + 1, remaining, chosen, used, boards);
    };
    return backtrack(0, target, [], new Set(), new Set());
  };

  // Cross-board generalization of hintRegionLineQuotaFill('strong'): once
  // a cross-board combo of regions' guarantees sums exactly to a line's
  // remaining need, every other empty cell in that line must be a dot.
  p.hintCrossBoardRegionLineQuotaFill = function () {
    const guarantees = this._regionLineGuarantees('strong');
    const candidates = [];

    for (const [key, entries] of guarantees) {
      const [kind, idxStr] = key.split(':');
      const lineIdx = Number(idxStr);
      const lineIndices = kind === 'row' ? this.axisIndices.Row[lineIdx] : this.axisIndices.Column[lineIdx];

      const stars = lineIndices.filter(i => this.vState(i) === CELL.STAR).length;
      const needed = this.starsPerGroup - stars;
      if (needed <= 0) continue;
      const avail = lineIndices.filter(i => this.vState(i) === CELL.NONE);
      if (avail.length === 0) continue;

      const combo = this._findCrossBoardSubsetSumCombo(entries, needed);
      if (!combo) continue;

      const covered = new Set(combo.flatMap(e => e.unit.indices));
      const targets = avail.filter(i => !covered.has(i));
      if (targets.length === 0) continue;

      // One outline color per matched region -- see hintRegionLineQuotaFill.
      const colors = this._comboOutlineColors(combo.map(e => e.unit));

      candidates.push({
        boardIdx: undefined,
        description: `${this._cap(this._lineName(kind, lineIdx))} (amber-outlined) still needs ${needed} star${needed === 1 ? '' : 's'}. `
          + this._withLead(this._levelLead('strong'), `The ${this._colorsPhraseWithBoards(combo.map(e => e.unit), colors)} always `
          + `put${combo.length === 1 ? 's' : ''} at least ${needed} there between them — so ${this._lineName(kind, lineIdx)} cannot hold a star anywhere else.`),
        highlights: [],
        marks: targets.map(idx => ({ idx, color: HINT_COLOR.TARGET })),
        // Outline each matched region on its own board instead of filling
        // its cells, plus the line itself (amber) on one representative
        // board -- same single board the old lineHighlight used, since
        // the line's own identity doesn't depend on which board's copy of
        // the matched regions it's shown next to.
        regionOutlines: [
          ...combo.map(({ unit }, i) => ({ indices: unit.indices, color: colors[i], boardIdx: unit.boardIdx })),
          { indices: lineIndices, color: 'amber', boardIdx: combo[0].unit.boardIdx, inset: true },
        ],
      });
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => a.marks[0].idx - b.marks[0].idx);
    return candidates;
  };

  // Cross-board generalization of hintRegionLinePartitionForced('strong'):
  // once a cross-board combo pins a region's in-line count to an exact k,
  // its remainder (own quota minus k) is pinned too, on both sides of the
  // split -- and either side's local placement problem may force a
  // specific cell to be a star.
  p.hintCrossBoardRegionLinePartitionForced = function () {
    const guarantees = this._regionLineGuarantees('strong');
    const seen = new Map();

    for (const [key, entries] of guarantees) {
      const [kind, idxStr] = key.split(':');
      const lineIdx = Number(idxStr);
      const lineIndices = kind === 'row' ? this.axisIndices.Row[lineIdx] : this.axisIndices.Column[lineIdx];
      const inLine = kind === 'row'
        ? (cell => Math.floor(cell / this.n) === lineIdx)
        : (cell => cell % this.n === lineIdx);

      const stars = lineIndices.filter(i => this.vState(i) === CELL.STAR).length;
      const needed = this.starsPerGroup - stars;
      if (needed <= 0) continue;
      const avail = lineIndices.filter(i => this.vState(i) === CELL.NONE);
      if (avail.length === 0) continue;

      const combo = this._findCrossBoardSubsetSumCombo(entries, needed);
      if (!combo) continue;
      // Always >= 2 regions by construction (_findCrossBoardSubsetSumCombo
      // requires >= 2 distinct boards), carried on every fact below so the
      // hint can show every region the exact-count claim actually depends
      // on -- see the identical comment in
      // _regionLinePartitionForcedFactsImpl.
      const comboUnits = combo.map(e => e.unit);

      for (const { unit, k } of combo) {
        const regionStars = unit.indices.filter(i => this.vState(i) === CELL.STAR).length;
        const regionNeeded = this.starsPerGroup - regionStars;
        const outsideCount = regionNeeded - k;

        const insideCells = unit.indices.filter(i => this.vState(i) === CELL.NONE && inLine(i));
        const outsideCells = unit.indices.filter(i => this.vState(i) === CELL.NONE && !inLine(i));
        const existingStars = unit.indices.filter(i => this.vState(i) === CELL.STAR);

        if (k >= 1) {
          const forced = this._forcedCellsInGroup(insideCells, k, existingStars);
          if (forced.length > 0) {
            const fkey = this._groupKey(forced);
            if (!seen.has(fkey)) {
              seen.set(fkey, { unit, comboUnits, side: 'inside', forcedCells: forced, lineKind: kind, lineIdx, lineNeeded: needed, lineCount: k, restCount: outsideCount });
            }
          }
        }
        if (outsideCount >= 1) {
          const forced = this._forcedCellsInGroup(outsideCells, outsideCount, existingStars);
          if (forced.length > 0) {
            const fkey = this._groupKey(forced);
            if (!seen.has(fkey)) {
              seen.set(fkey, { unit, comboUnits, side: 'outside', forcedCells: forced, lineKind: kind, lineIdx, lineNeeded: needed, lineCount: k, restCount: outsideCount });
            }
          }
        }
      }
    }

    const candidates = [...seen.values()];
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => a.forcedCells[0] - b.forcedCells[0]);

    return candidates.map(({ unit, comboUnits, side, forcedCells, lineKind, lineIdx, lineNeeded, lineCount, restCount }) => {
      const cellWord = forcedCells.length === 1 ? 'cell' : 'cells';
      const lineIndices = lineKind === 'row' ? this.axisIndices.Row[lineIdx] : this.axisIndices.Column[lineIdx];

      // One outline color per region in the matched combo -- see the
      // same-board sibling's identical comment in
      // hintRegionLinePartitionForced. Always >= 2 regions here (cross-board
      // by construction), so this always takes the multi-region phrasing.
      const colors = this._comboOutlineColors(comboUnits);
      const ownColor = colors[comboUnits.findIndex(u => u === unit)];

      return {
        boardIdx: undefined,
        // See the same-board sibling's identical comment on why this leads
        // with "no matter how... always" instead of asserting the region's
        // own guarantee flat, and names every region in the combo instead
        // of just this one -- the "combined with a region on another
        // board" clause used to leave that other region (and which board
        // it's on) unstated and unoutlined entirely.
        description: this._withLead(this._levelLead('strong'), `The ${this._colorsPhraseWithBoards(comboUnits, colors)} supply ${lineNeeded === 2 ? 'both stars' : `all ${lineNeeded} stars`} ${this._lineName(lineKind, lineIdx)} (amber-outlined) still needs, `
          + `so the ${ownColor}-outlined region puts exactly ${lineCount} star${lineCount === 1 ? '' : 's'} in ${this._lineName(lineKind, lineIdx)}${side === 'outside' ? `, leaving ${restCount} star${restCount === 1 ? '' : 's'} for the rest of the region` : ''} `
          + `— every way to do that includes the marked ${cellWord}.`),
        highlights: [],
        marks: forcedCells.map(idx => ({ idx, color: HINT_COLOR.TARGET_STAR })),
        // Outline every region in the matched combo, each on its own board,
        // in its own color -- see the same-board sibling's identical
        // comment in hintRegionLinePartitionForced.
        regionOutlines: [
          ...comboUnits.map((u, i) => ({ indices: u.indices, color: colors[i], boardIdx: u.boardIdx })),
          { indices: lineIndices, color: 'amber', boardIdx: unit.boardIdx, inset: true },
        ],
      };
    });
  };

  // -- Restored from pre-experiment (2★+) --------------------------------------
  //
  // Three rule families that were cut during the multi-star-rules-experiment
  // stripping pass and later restored by explicit request. (The Clump and
  // Witness at-least-1/at-most-1 families from that same pass stay cut --
  // superseded by the Tiles/region-line-quota-fill rules above, or judged too
  // hard to explain to a player, per that decision.)

  // Rule (2★/3★): For a row/column/region with missing stars, enumerate every valid
  // way to place its remaining stars. If EVERY one of those completions exactly fills
  // up some OTHER row/column/region (of a different type), then that other unit's
  // entire remaining quota is guaranteed to come from this unit no matter which
  // completion turns out to be true -- so any of its other empty cells (outside this
  // unit) must be dots. Checked in both directions: a region's placements can force a
  // row or column, and a row's or column's placements can force a region (or the
  // other axis).
  //
  // level is 'intermediate' or 'strong' (no 'weak' -- a capacity-free version of this
  // rule wouldn't reliably prove anything, since the whole deduction hinges on quota
  // bookkeeping). See _unitCompletionsByLevel: 'intermediate' only ever needs one
  // board's regions to reach its conclusion; 'strong' may need both.
  p.hintUnitCompletionSatisfiesOtherUnit = function (level = 'strong') {
    const candidateMap = new Map(); // "unitLabel|otherLabel" -> candidate, deduped across scopes

    for (const unit of this.units) {
      const rawCompletionSets = this._unitCompletionsByLevel(unit, level);
      if (!rawCompletionSets.some(combos => combos !== null && combos.length > 0)) continue;

      const sourceKind = this._unitKind(unit);
      const avail = unit.indices.filter(i => this.vState(i) === CELL.NONE);
      const scopes = unit.boardIdx !== undefined ? [unit.boardIdx] : this.boardIndices;

      rawCompletionSets.forEach((combos, i) => {
        if (combos === null || combos.length === 0) return;
        // For 'intermediate', an "other" unit is only a fair candidate if
        // it's visible from THIS SAME scope's single-board viewpoint --
        // a region on a different board isn't something this particular
        // completion set's reasoning ever looked at.
        const scopeBoardIdx = level === 'intermediate' ? scopes[i] : null;

        const seenLabels = new Set();
        const others = [];
        for (const idx of avail) {
          for (const otherUnit of this._unitsByCell[idx]) {
            if (otherUnit.label === unit.label) continue;
            if (this._unitKind(otherUnit) === sourceKind) continue;
            if (scopeBoardIdx !== null && otherUnit.boardIdx !== undefined && otherUnit.boardIdx !== scopeBoardIdx) continue;
            if (seenLabels.has(otherUnit.label)) continue;
            seenLabels.add(otherUnit.label);
            others.push(otherUnit);
          }
        }

        for (const other of others) {
          const key = `${unit.label}|${other.label}`;
          if (candidateMap.has(key)) continue;

          const otherStars = other.indices.filter(i => this.vState(i) === CELL.STAR).length;
          const otherNeeded = this.starsPerGroup - otherStars;
          if (otherNeeded <= 0) continue;

          const otherSet = new Set(other.indices);
          let allSatisfy = true;
          for (const combo of combos) {
            let count = 0;
            for (const c of combo) {
              if (otherSet.has(c)) count++;
            }
            if (count !== otherNeeded) { allSatisfy = false; break; }
          }
          if (!allSatisfy) continue;

          const unitSet = new Set(unit.indices);
          const targets = other.indices.filter(idx => !unitSet.has(idx) && this.vState(idx) === CELL.NONE);
          if (targets.length > 0) {
            candidateMap.set(key, { unit, other, targets, scopeBoardIdx });
          }
        }
      });
    }

    const candidates = [...candidateMap.values()];
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => (a.targets[0] ?? 0) - (b.targets[0] ?? 0));

    const lead = this._levelLead(level);
    const coloredRef = (u, color) => this._unitKind(u) === "region"
      ? `the ${color}-outlined region` : `${this._unitRef(u)} (${color}-outlined)`;
    return candidates.map(({ unit, other, targets, scopeBoardIdx }) => {
      const outlineFor = (u, color) => (level === 'intermediate' && u.boardIdx === undefined && scopeBoardIdx !== null)
        ? [{ indices: u.indices, color, boardIdx: scopeBoardIdx }]
        : this._outlineEntriesFor(u, color);
      const remNeeded = this.starsPerGroup - unit.indices.filter(i => this.vState(i) === CELL.STAR).length;
      const remStarsWord = remNeeded === 1 ? 'remaining star' : 'remaining stars';
      return {
        description: this._withLead(lead, `Every way to place ${coloredRef(unit, 'blue')}'s ${remStarsWord} completely fills ${coloredRef(other, 'brown')}, so it cannot hold a star anywhere else.`),
        highlights: [],
        marks: targets.map(idx => ({ idx, color: HINT_COLOR.TARGET })),
        boardIdx: level === 'strong' && this.boardIndices.length > 1
          ? undefined
          : (unit.boardIdx ?? other.boardIdx ?? scopeBoardIdx ?? undefined),
        // Prototype: outline both units instead of filling the source's
        // cells (the "other" unit previously had no visual treatment at
        // all). See _outlineEntriesFor/_buildRegionOutlineSvg.
        regionOutlines: [
          ...outlineFor(unit, 'blue'),
          ...outlineFor(other, 'brown'),
        ],
      };
    });
  };
}
