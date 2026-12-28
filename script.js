import { PuzzleSolver } from './solver.js';
import { CELL, markColor, markTexture, makeMark } from './constants.js';
import { storageManager } from './storage.js';
import { safeStorage } from './safe-storage.js';
import { isRegionlessBoard } from './geometry.js';
import { applyRenderer } from './renderer.js';
import { applyInput } from './input.js';
import { applyKeybindings } from './keybindings.js';
import { applyPrint } from './print.js';
import { applyPuzzleLoader } from './puzzle-loader.js';
import { applyRules } from './rules.js';
import { applyHistory } from './history.js';
import { sound } from './sound.js';

// Daily puzzle tier labels, in slot order (slot 1 = beginner, ... slot 4 =
// expert). Single source of truth for both the label -> slot and
// slot -> label directions (readUrlParams / updateUrlParams).
const DAILY_TIER_LABELS = ['beginner', 'medium', 'hard', 'expert'];

class StarBattleGame {
  // --- Initialization ---

  // Bootstrap the game: set up global input handling and fetch puzzle data.
  constructor() {
    // The storage singleton, reached through the instance so tests can swap in
    // a fake (tests/daily-share.test.mjs).
    this._deps = { storageManager };

    this.puzzleCache = new Map();
    this.categories = [];
    this.loadedPuzzles = [];
    this.draggedIndices = [];
    this.timerInterval = null;
    this.timerStartTime = null;
    this.timerElapsedTime = 0;
    // True once the player has made their first move this puzzle-session.
    // Gates auto-resume (validate()) so the timer never starts on its own
    // before the player has actually touched the board.
    this._timerStarted = false;
    // True once this puzzle has been solved this session. Once set, the
    // timer stays stopped for good (even if the player later undoes a star
    // and "unsolves" it) — solve time was already recorded at the moment of
    // solving, so there's nothing further to time.
    this._timerLocked = false;
    // Set up global listeners before game initialization.
    this.setupGlobalListeners();
    // Deferred, so the warning lands after whatever the failing action shows.
    safeStorage.onSaveFailure(() => setTimeout(() => this._warnIfNotSaving()));
    document.addEventListener('DOMContentLoaded', () => this.initGame());
  }

  // Fetch the manifest, populate the category menu, and load the initial puzzle.
  async initGame() {
    try {
      const resp = await fetch('data/manifest.json');
      const data = await resp.json();
      this.categories = data.categories;
      this.groups = data.groups ?? {};

      this.setupMenu();
      this.setupControls();
      this.setupHelpModal();
      this.setupChangelogModal();
      this.setupResetModal();

      const catSelect = document.getElementById('category-select');
      if (this.categories.length > 0) {
        const { catId, puzNum } = this.readUrlParams();

        // Load target category if specified in URL (handling custom CSVs directly),
        // otherwise default to the first manifest category.
        const manifestCat = this.categories.find(c => c.id === catId);
        // data/daily_<tier>.csv files exist on disk and would otherwise look
        // like valid arbitrary-CSV category IDs, but they're only meant to
        // be reached through loadDailyCategory's "today's puzzle per tier"
        // rotation (?book=daily&puzzle=<tier>) -- exclude them here so a
        // stray ?book=daily_beginner doesn't bypass that and load the whole
        // tier file as its own browsable book.
        const isArbitraryCsv = catId && !manifestCat && !catId.startsWith('daily_');

        let unknownBook = false;
        if (isArbitraryCsv) {
          // Unlike the select-change path, nothing else toggles loading
          // state here, and browse-btn starts disabled in index.html.
          this.setLoading(true);
          try {
            await this.loadCategory(catId, puzNum ?? this._getRememberedPuzzleNum(catId));
            const nameEl = document.getElementById('bpb-current-name');
            if (nameEl) nameEl.textContent = catId;
          } catch (err) {
            console.warn(`Could not open book '${catId}':`, err);
            unknownBook = true;
          } finally {
            this.setLoading(false);
          }
        }

        if (!isArbitraryCsv || unknownBook) {
          // A removed or mistyped book falls back to the default one, whose
          // puzzle number has nothing to do with the one in the URL.
          const target = manifestCat ?? this.categories[0];
          catSelect.value = target.id;
          catSelect.dispatchEvent(new CustomEvent('change', {
            detail: unknownBook
              ? {
                targetPuz: this._getRememberedPuzzleNum(target.id),
                notice: `Couldn't open that book, so here is ${target.label}.`,
              }
              : {
                targetPuz: puzNum ?? (
                  catId || this.isDailyCategory(target.id)
                    ? this._getRememberedPuzzleNum(target.id)
                    : 1
                ),
              },
          }));
        }
      }
    } catch (e) {
      console.error(e);
      this.showToast("Failed to load game data", "error");
    }
  }

  // Initialize game state for a new puzzle and render both boards.
  async loadPuzzle(puzzleData, categoryId, loadToken) {
    const token = loadToken ?? this._nextLoadToken();
    const uniqueId = await this.computePuzzleId(puzzleData);
    if (this._loadToken !== token) return;

    // Flush the outgoing puzzle's timer progress before switching away —
    // currentPuzzleUniqueId and this.state are about to change, and
    // _persistTimerProgress needs the old ones to save against the right
    // puzzle. (No-ops safely on the very first load, since there's no prior
    // puzzle yet.)
    this._persistTimerProgress();
    this._stashHistory();
    this._stopTimer();

    this._initPuzzleState(puzzleData, categoryId, uniqueId);
    this._renderBoards();
    this._updateBoardsMatchHelpText();
    this._syncPuzzleLoadBookkeeping(categoryId, puzzleData);
    // After _syncPuzzleLoadBookkeeping so window.location.search already holds
    // this puzzle's book/puzzle params for the How-to-Solve back links.
    this._updateStarsBadges();

    this.solver = new PuzzleSolver(this);
    this._initTimerForPuzzle();
  }

  // Populate all the plain game-state fields a fresh puzzle needs
  // (identity, geometry, solution, blank board/history). Doesn't touch the
  // DOM -- see _renderBoards for that.
  _initPuzzleState(puzzleData, categoryId, uniqueId) {
    this.currentPuzzleUniqueId = uniqueId;
    this.currentCategoryId = categoryId;
    this.currentPuzzle = puzzleData;

    this.n = puzzleData.N;
    this.solution = puzzleData.solution;
    const solutionStars = (this.solution.match(/x/g) || []).length;
    this.starsPerGroup = Math.round(solutionStars / this.n) || 1;
    this.regions = puzzleData.boards || [puzzleData.board1, puzzleData.board2];

    // Build the void set from first board (all boards share the same void mask).
    this.voidCells = new Set();
    for (let i = 0; i < this.regions[0].length; i++) {
      if (this.regions[0][i] === '*') this.voidCells.add(i);
    }

    this.state = new Array(this.n * this.n).fill(CELL.NONE);
    this.highlights = new Array(this.n * this.n).fill(null);
    this._hasRenderedHighlights = false;
    this._marksHidden = false;
    this._syncMarksToggle?.();
    this.history = [];
    this.historyIdx = -1;
  }

  // Tear down the old board DOM and build fresh containers/grids for
  // this.regions, then apply the visuals/settings that depend on them
  // existing. Assumes _initPuzzleState has already run this load.
  _renderBoards() {
    // Dynamically clear existing board containers from boards-wrapper.
    document.querySelectorAll('#boards-wrapper .board-container').forEach(el => el.remove());
    this._resetCellCache();
    document.documentElement.style.setProperty('--grid-n', this.n);
    document.documentElement.style.setProperty('--board-count', this.regions.length);

    // Create and append containers for each board dynamically.
    const boardsWrapper = document.getElementById('boards-wrapper');
    this.regions.forEach((regionString, idx) => {
      const section = document.createElement('section');
      section.className = 'board-container';
      section.setAttribute('aria-label', `Board ${idx + 1}`);

      const h2 = document.createElement('h2');
      h2.textContent = `Board ${idx + 1}`;
      section.appendChild(h2);

      const boardDiv = document.createElement('div');
      boardDiv.id = `board${idx + 1}`;
      boardDiv.className = 'grid-wrapper';
      section.appendChild(boardDiv);

      boardsWrapper.appendChild(section);
      this.renderBoard(`board${idx + 1}`, regionString);
    });

    // Tab mode depends on the board containers created just above, so (like
    // axis labels) it's applied here per puzzle load rather than at initial
    // settings setup, where the boards don't exist yet.
    this._applyTabMode(safeStorage.getItem('setting-tab-mode') === 'true');

    this.updateVisuals();
  }

  // Update the small star-count badges (book picker button, help modal)
  // to match this puzzle's starsPerGroup. The help modal's rule paragraph
  // also swaps wording entirely for a regionless ("shapeless") puzzle --
  // there's no region to mention, and voids (if any) are worth calling out
  // in their place -- rebuilt via innerHTML each time rather than just
  // updating a nested <strong>, since the two versions' surrounding text
  // differs, not just the star count.
  _updateStarsBadges() {
    if (!this.starsPerGroup || !this.regions) return;
    const starsBadge = document.getElementById('bpb-current-stars');
    if (starsBadge) {
      starsBadge.textContent = `${'★'.repeat(this.starsPerGroup)}`;
    }
    const starsText = this.starsPerGroup === 1 ? '1 star' : `${this.starsPerGroup} stars`;
    const isRegionless = this.regions?.every(r => isRegionlessBoard(r));
    const ruleText = document.getElementById('help-rule-text');
    if (ruleText) {
      // Void cells render as --text-primary (style.css) -- near-black in
      // light mode, near-white in dark mode -- so which word is accurate
      // depends on the current theme, tracked as data-theme on <html>.
      const voidColor = document.documentElement.getAttribute('data-theme') === 'dark' ? 'White' : 'Black';
      ruleText.innerHTML = isRegionless
        ? `Place exactly <strong>${starsText}</strong> per row and column on each board. ${voidColor} cells cannot hold a star. Stars cannot touch each other, even diagonally.`
        : `Place exactly <strong>${starsText}</strong> per row, column, and bold region on each board. Stars cannot touch each other, even diagonally.`;
    }
    const solve2Link = document.getElementById('help-solve2-link');
    if (solve2Link) {
      solve2Link.hidden = this.starsPerGroup <= 1;
    }

    // Thread the current book+puzzle through to the How-to-Solve docs so
    // their "Back to the game" link can return here instead of the game's
    // default puzzle -- read straight from the URL's own book/puzzle
    // params (kept in sync by updateUrlParams) rather than any parsed/
    // normalized form, so daily's label-based puzzle param (e.g.
    // "beginner") round-trips correctly too, not just numeric puzzles.
    const currentParams = new URLSearchParams(window.location.search);
    const backBook = currentParams.get('book');
    const backPuzzle = currentParams.get('puzzle');
    const backQuery = backBook
      ? `&book=${encodeURIComponent(backBook)}${backPuzzle ? `&puzzle=${encodeURIComponent(backPuzzle)}` : ''}`
      : '';
    const hash = isRegionless ? '#regionless' : '';
    const solve1Anchor = document.getElementById('help-solve1-link');
    if (solve1Anchor) {
      solve1Anchor.href = `doc.html?file=how_to_solve.md${backQuery}${hash}`;
    }
    const solve2Anchor = document.getElementById('help-solve2-anchor');
    if (solve2Anchor) {
      solve2Anchor.href = `doc.html?file=how_to_solve2.md${backQuery}${hash}`;
    }
  }

  // The "boards always match" help paragraph only makes sense once there's
  // more than one board to match -- omit it entirely for single-board
  // (mono) puzzles, say "the other board" for the common 2-board case, and
  // "the other N boards" for anything larger (triplets, quadruplets, ...).
  _updateBoardsMatchHelpText() {
    const para = document.getElementById('help-boards-match-text');
    const countSpan = document.getElementById('help-boards-match-count');
    if (!para || !countSpan) return;

    const numBoards = this.regions.length;
    para.hidden = numBoards <= 1;
    if (numBoards === 2) {
      countSpan.textContent = 'the other board';
    } else if (numBoards > 2) {
      countSpan.textContent = `the other ${numBoards - 1} boards`;
    }
  }

  // Everything else a puzzle load needs to keep in sync: load-toast,
  // saved progress, undo/redo button state, and URL/position bookkeeping.
  _syncPuzzleLoadBookkeeping(categoryId, puzzleData) {
    this.showToastOnLoad(categoryId, puzzleData.id);
    this.loadProgress({ suppressWinToast: true });
    this._restoreHistory();
    this._warnIfNotSaving(); // after the load toast, which it replaces
    this.updateControls();
    this.updateUrlParams(categoryId, puzzleData.id);
    if (this.isDailyCategory(categoryId)) {
      this._rememberDailySlot(this.currentPuzzleNum);
    } else {
      this._rememberPuzzlePosition(categoryId, puzzleData.id);
    }
  }

  // Initialize the timer for this puzzle. It does NOT start running yet —
  // it stays paused until the player's first move (see _startTimerIfNeeded),
  // so simply browsing to a puzzle never burns solve time. If there's a
  // saved in-progress elapsed time for an unsolved puzzle, resume from
  // there instead of zero; if the puzzle is already solved, show its
  // recorded best time instead of zeroing it out.
  _initTimerForPuzzle() {
    this._stopTimer();
    this._timerStarted = false;
    this._timerLocked = false;
    this.timerStartTime = null;
    if (this.isSolved()) {
      // Defaults to 0 only if no time was ever recorded for this puzzle
      // (e.g. solved before the timer feature existed, or solved on
      // another device).
      const bestTime = storageManager.getSolveTime(this.currentPuzzleUniqueId);
      this.timerElapsedTime = typeof bestTime === 'number' ? bestTime : 0;
      this._timerLocked = true;
    } else {
      const savedElapsed = storageManager.getElapsedTime(this.currentPuzzleUniqueId);
      this.timerElapsedTime = typeof savedElapsed === 'number' ? savedElapsed : 0;
    }
    this._updateTimerDisplay(this.timerElapsedTime);
  }

  showToastOnLoad(catId, puzId) {
    if (this.isDailyCategory(catId)) {
      // The daily puzzles turn over on Boston time (see _getBostonDateStr),
      // so name that date, not the device's.
      const today = new Date().toLocaleDateString(undefined, {
        timeZone: 'America/New_York', month: 'long', day: 'numeric'
      });
      const label = this.currentPuzzle?.dailyLabel ?? '';
      const sundayNote = label === 'Expert' ? ' ☀️ Sundays only' : '';
      this.showToast(`Daily ${label} — ${today}${sundayNote}`);
    } else {
      this.showToast(`Playing Puzzle ${puzId}`, "info");
    }
  }

  // Once per visit, say that nothing is being saved. Waits for a puzzle to be
  // on screen so the load toast doesn't immediately cover it.
  _warnIfNotSaving() {
    if (this._saveWarningShown || !safeStorage.saveFailed || !this.state) return;
    this._saveWarningShown = true;
    this.showToast("Your browser isn't letting the game save. Progress will be lost when you close this page.", 'error', 8000);
  }

  // --- Game State ---

  // Handle initial pointer action on a cell. Left-click cycles states and
  // begins drag sessions; right-click toggles stars directly.
  handleStart(idx, isRightClick) {
    if (this.voidCells?.has(idx)) return;
    const toast = document.getElementById('toast');
    const isWinToast = toast.classList.contains('toast-win') &&
      !toast.classList.contains('toast-hidden');
    if (!isWinToast) this.hideToast();
    this.isDragging = true;

    if (isRightClick && this._inMarkMode()) {
      // In color/texture mode, right-click erases the cell's mark of the
      // picked kind.
      this._applyBrush([idx], true);
      this.isDragging = false;
    } else if (isRightClick) {
      this._getCellsByIndex(idx).forEach(cell => {
        cell.classList.add('cell-drag-highlight');
      });
      this.applyState(idx, this.state[idx] === CELL.STAR ? CELL.NONE : CELL.STAR);
      this.saveHistory();
      this.isDragging = false;
      setTimeout(() => {
        this._getCellsByIndex(idx).forEach(cell => {
          cell.classList.remove('cell-drag-highlight');
        });
      }, 80);
    } else {
      // A color drag that starts on an already-so-colored cell erases (see
      // _commitHighlightDrag); flag it so its preview isn't shown in color.
      document.body.classList.toggle('hl-erasing',
        this._inMarkMode() && !this._marksHidden && this._brushPartOf(this.highlights[idx]) === this._brushIndex());
      this.draggedIndices = [idx];
      this._getCellsByIndex(idx).forEach(cell => {
        cell.classList.add('cell-drag-highlight');
      });
    }
  }

  // Paint dots on empty cells during drag actions.
  handleDrag(idx) {
    if (this.voidCells?.has(idx)) return;
    if (!this.isDragging || this.draggedIndices.includes(idx)) return;
    this.draggedIndices.push(idx);
    sound.dragTick(this.draggedIndices.length - 1);
    this._getCellsByIndex(idx).forEach(cell => {
      cell.classList.add('cell-drag-highlight');
    });
  }

  // --- Cell marks (colors and textures) ---
  //
  // One brush at a time: a color OR a texture (this.activeHighlight /
  // this.activeTexture, at most one non-null), or neither for dot/star mode.
  // A cell can hold one color AND one texture (constants.js's markColor /
  // markTexture / makeMark); a brush only ever touches its own kind.

  _inMarkMode() {
    return this.activeHighlight != null || this.activeTexture != null;
  }

  // The index of the picked color or texture.
  _brushIndex() {
    return this.activeHighlight ?? this.activeTexture;
  }

  // The part of `mark` the current brush paints: its color or its texture.
  _brushPartOf(mark) {
    return this.activeHighlight != null ? markColor(mark) : markTexture(mark);
  }

  // Cells holding a dot or star can be marked too: the mark is kept but not
  // drawn (see _renderHighlights) and shows once the dot or star is gone.
  _commitDrag() {
    if (!this.draggedIndices || this.draggedIndices.length === 0) return;
    if (this._inMarkMode()) { this._commitHighlightDrag(); return; }

    if (this.draggedIndices.length === 1) {
      const idx = this.draggedIndices[0];
      const current = this.state[idx];
      if (current === CELL.STAR) {
        this.applyState(idx, CELL.NONE);
      } else {
        const next = current === CELL.NONE ? CELL.DOT : CELL.STAR;
        this.applyState(idx, next);
      }
    } else {
      let changed = false;
      for (const idx of this.draggedIndices) {
        if (this.state[idx] === CELL.NONE) {
          this.applyState(idx, CELL.DOT, { suppressWinToast: true, debounceMs: 0, deferSync: true });
          changed = true;
        }
      }
      if (changed) {
        this._renderHighlights();
        this.validate();
        this.saveCurrentState();
      }
    }

    this.saveHistory();
    this.draggedIndices = [];
  }

  // Commit a click/drag made while a color or texture is selected. The first
  // cell decides the gesture: starting on a cell that already has the
  // selected color (or texture) erases across the whole drag, otherwise it
  // paints.
  _commitHighlightDrag() {
    // Hidden marks can't be seen, so a stroke never erases them: it just paints (and shows them all again).
    const erase = !this._marksHidden && this._brushPartOf(this.highlights[this.draggedIndices[0]]) === this._brushIndex();
    this._applyBrush(this.draggedIndices, erase);
    this.draggedIndices = [];
  }

  // Paint (or erase) the current brush's kind of mark on each of `indices`,
  // leaving the other kind alone, as ONE undoable event.
  _applyBrush(indices, erase) {
    const fromColor = this.activeHighlight != null;
    const picked = erase ? null : this._brushIndex();
    const next = indices
      .filter(idx => !this.voidCells?.has(idx))
      .map(idx => {
        const mark = this.highlights[idx];
        return [idx, fromColor ? makeMark(picked, markTexture(mark)) : makeMark(markColor(mark), picked)];
      });
    this._setHighlights(next);
    if (next.length === 1) {
      if (erase) sound.clear(); else sound.dot();
    }
  }

  // Write marks, given as [index, mark] pairs, as ONE undoable event. Marks
  // never touch cell state, dots or stars. Adding a mark while they are
  // hidden shows them all again.
  _setHighlights(entries) {
    if (this._marksHidden) this._setMarksHidden(false);
    for (const [idx, mark] of entries) {
      if (!this.voidCells?.has(idx)) this.highlights[idx] = mark;
    }
    this._renderHighlights();
    this.saveCurrentState();
    this.saveHistory();
  }

  clearDragHighlights() {
    document.body.classList.remove('hl-erasing');
    document.querySelectorAll('.cell-drag-highlight').forEach(cell => {
      cell.classList.remove('cell-drag-highlight');
    });
  }

  // Apply state change to a cell, update visuals, validate, and persist.
  applyState(idx, type, { suppressWinToast = false, debounceMs, deferSync = false } = {}) {
    if (this.voidCells?.has(idx)) return;
    const prev = this.state[idx];
    if (prev === type) return;
    this._startTimerIfNeeded();
    this.state[idx] = type;
    this._getCellsByIndex(idx).forEach(cell => {
      this.updateCellVisual(cell, type);
    });

    // Track/retract dot provenance so removing a star cleanly retracts only
    // the dots it alone justified -- see rules.js's dot-provenance helpers.
    if (type === CELL.DOT) {
      // Only reachable from CELL.NONE today (the click cycle goes
      // STAR -> NONE -> DOT -> STAR, and drag-painting only fills NONE
      // cells), so this is always a fresh, player-placed dot.
      this._addDotReason(idx, 'manual');
    } else {
      // Leaving DOT (to STAR) or STAR (to NONE): idx itself isn't a dot
      // anymore, so its own reason bookkeeping is moot.
      this.dotReasons?.delete(idx);
      if (prev === CELL.STAR && type === CELL.NONE) {
        this._removeStarAsReason(idx);
      }
    }

    // Delay dot placement validation to prevent flashing during double-clicks.
    const delay = debounceMs ?? (type === CELL.DOT ? 200 : 0);

    const autoFillEnabled = !this._suppressAutoFill &&
      safeStorage.getItem('setting-auto-fill-dots') === 'true';

    // Automatically fill dots in the same row, column, and region when placing a star.
    if (type === CELL.STAR && autoFillEnabled) {
      this._suppressAutoFill = true;
      this._autoFillDots(idx);
      this._suppressAutoFill = false;
    }

    // Removing a star can "reveal" that the vacated cell itself should
    // immediately be a dot again -- e.g. it's still adjacent to another
    // star, or its row/column/region already met quota via other stars.
    // Both were true all along; a star cell is just exempt from being
    // dotted, so neither ever got recorded while idx was the star itself.
    if (prev === CELL.STAR && type === CELL.NONE && autoFillEnabled) {
      this._suppressAutoFill = true;
      this._refillIfNowJustified(idx);
      this._suppressAutoFill = false;
    }

    if (deferSync) return;

    // A cell holding a dot or star hides its mark (it stays in memory and
    // returns if the dot goes), so refresh what's drawn. Star edits can
    // auto-dot or retract other cells, so re-render all highlights for those;
    // single-cell dot/none edits only touch idx.
    if (type === CELL.STAR || prev === CELL.STAR || !this._renderHighlightForIndex) {
      this._renderHighlights();
    } else {
      this._renderHighlightForIndex(idx);
    }

    const result = this.validate({ suppressWinToast, debounceMs: delay });
    this.saveCurrentState();

    if (!result?.isNewWin) {
      if (type === CELL.STAR) {
        if (result?.errorIndices?.has(idx)) {
          sound.conflict();
        } else {
          sound.star();
        }
      } else if (type === CELL.DOT) {
        sound.dot();
      } else if (type === CELL.NONE) {
        sound.clear();
      }
    }
  }

  // --- Hints ---

  // Request a hint from the solver and update UI.
  //
  // Pressing Hint while a hint is on screen cycles to the next one;
  // pressing it after the hint was dismissed (clicking elsewhere) brings
  // the SAME hint back, so a long multi-step explanation can be re-read
  // without losing your place.
  //
  // With the "Incremental hints" setting on, each hint takes two presses:
  // the first shows a NUDGE (where to look; see solver-nudges.js), the
  // second the full hint, and the next press moves on to the following
  // hint's nudge. _hintStep remembers the hint in progress:
  //   { solver, state, hint, stage: 'nudge' | 'full' }
  // and only applies while the board is unchanged (same solver instance and
  // state string), so a move, undo-to-elsewhere or new puzzle starts fresh.
  // Pressing Hint after dismissing a nudge goes on to the full hint (the
  // player is asking for more); after dismissing a full hint it re-shows it,
  // exactly as without the setting. Rules with no nudge (getNudge returns
  // null: errors, "already solved", the peek at the solution) show the full
  // hint at once.
  getHint() {
    const incremental = safeStorage.getItem('setting-incremental-hints') === 'true';
    const state = this.state.join(',');
    const step = this._hintStep;
    const live = incremental && step && step.solver === this.solver && step.state === state;

    if (live && (step.stage === 'nudge' || this._hintDisplayed !== true)) {
      this.clearHintUI();
      step.stage = 'full';
      this.applyHintUI(step.hint);
      this._hintDisplayed = true;
      return;
    }

    const advance = this._hintDisplayed === true;
    this.clearHintUI();
    const hint = this.solver.getHint({ advance });
    if (!hint) {
      this._hintStep = null;
      this.showToast("No hints found!", "info");
      return;
    }
    const nudge = incremental ? this.solver.getNudge(hint) : null;
    this._hintStep = incremental
      ? { solver: this.solver, state, hint, stage: nudge ? 'nudge' : 'full' }
      : null;
    this.applyHintUI(nudge ?? hint);
    this._hintDisplayed = true;
  }

  // --- URL Parameters ---

  // Read category and puzzle index from URL query parameters.
  readUrlParams() {
    const params = new URLSearchParams(window.location.search);
    const catId = params.get('book');
    const puzzleParam = params.get('puzzle');

    // Map daily labels to slot indices. Expert is restricted to Sundays.
    const slotFromLabel = DAILY_TIER_LABELS.indexOf(puzzleParam) + 1;
    let puzNum = (catId === 'daily' && slotFromLabel > 0)
      ? slotFromLabel
      : (puzzleParam !== null ? (parseInt(puzzleParam, 10) || 1) : null);

    if (catId === 'daily' && puzNum === 4 && !this.isSunday()) {
      puzNum = 3;
    }

    return { catId, puzNum };
  }

  // Update browser URL query parameters without creating a new history entry.
  // Daily omits `puzzle` so a tab left open on yesterday's Hard refreshes cleanly
  // to today's first unsolved daily instead of pinning to Hard across days
  // (same-day refreshes resume via date-keyed `sb_daily_slot` in localStorage).
  updateUrlParams(catId, puzNum) {
    const params = new URLSearchParams();
    params.set('book', catId);
    if (!this.isDailyCategory(catId)) {
      params.set('puzzle', puzNum);
    }
    window.history.replaceState(null, '', `?${params.toString()}`);
  }

  // Seconds on the clock right now: live while it runs, else what it stopped at.
  _currentElapsed() {
    return this.timerStartTime
      ? Math.floor((Date.now() - this.timerStartTime) / 1000)
      : this.timerElapsedTime;
  }

  // Bring timerElapsedTime up to date with the running clock and show it.
  _syncElapsedTime() {
    if (!this.timerStartTime) return;
    this.timerElapsedTime = this._currentElapsed();
    this._updateTimerDisplay(this.timerElapsedTime);
  }

  // Run the clock from timerElapsedTime (zero, or what a resume carries over).
  _startTimer() {
    this._stopTimer();
    this.timerStartTime = Date.now() - (this.timerElapsedTime * 1000);
    this.timerInterval = setInterval(() => this._syncElapsedTime(), 1000);
  }

  _stopTimer() {
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
  }

  // Start the timer the first (and only the first) time the player actually
  // makes a move this puzzle-session. Later pauses (tab switches) resume
  // through _resumeTimerFromBackground / validate() instead of this method.
  _startTimerIfNeeded() {
    if (this._timerStarted || this._timerLocked || this.isSolved()) return;
    this._timerStarted = true;
    this._startTimer();
  }

  // Pause the timer when the tab is backgrounded. Freezes timerElapsedTime
  // at the current value and clears timerStartTime so the timer reads as
  // genuinely stopped (not just throttled) until the tab regains focus.
  _pauseTimerForBackground() {
    this._syncElapsedTime();
    this._stopTimer();
    this.timerStartTime = null;
    this._persistTimerProgress();
  }

  // Resume the timer when the tab regains focus — but only if the player
  // had already started playing this session (never auto-starts a fresh,
  // untouched puzzle) and it isn't already solved.
  _resumeTimerFromBackground() {
    if (!this._timerStarted || this._timerLocked || this.isSolved()) return;
    this._startTimer();
  }
}

// Register mixins before instantiating
applyRenderer(StarBattleGame);
applyInput(StarBattleGame);
applyKeybindings(StarBattleGame);
applyPrint(StarBattleGame);
applyPuzzleLoader(StarBattleGame);
applyRules(StarBattleGame);
applyHistory(StarBattleGame);

new StarBattleGame();
