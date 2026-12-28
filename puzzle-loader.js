// Mixin for fetching, parsing, and caching puzzle data.

import { safeStorage } from './safe-storage.js';

// Fetches a URL and returns its text, throwing a descriptive error if the
// response isn't ok (e.g. a 404) instead of silently letting an error
// page's body get parsed as if it were puzzle CSV data.
async function fetchCsvText(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`);
  }
  return response.text();
}

// How many parsed books (the daily set counts as one) stay in memory. The
// biggest are a few MB each, so a long session through many books would
// otherwise hold them all.
const MAX_CACHED_BOOKS = 8;

export function applyPuzzleLoader(GameClass) {
  const p = GameClass.prototype;

  // --- Helpers ---

  // Check if category is the daily puzzle.
  p.isDailyCategory = function (catId) {
    return catId === 'daily';
  };

  // Recall the last puzzle visited in a book, so returning to it resumes
  // where the user left off instead of jumping back to puzzle 1. For Daily,
  // slot memory is date-keyed (Boston time) and returns null once the day
  // rolls over so loadDailyCategory starts at today's first unsolved puzzle.
  p._getRememberedPuzzleNum = function (catId) {
    if (this.isDailyCategory(catId)) {
      return this._getRememberedDailySlot();
    }
    const val = parseInt(safeStorage.getItem(`sb_last_puz_${catId}`), 10);
    return Number.isInteger(val) && val > 0 ? val : 1;
  };

  // Remember the current puzzle position for a book.
  p._rememberPuzzlePosition = function (catId, puzNum) {
    safeStorage.setItem(`sb_last_puz_${catId}`, String(puzNum));
  };

  p._getRememberedDailySlot = function () {
    const raw = safeStorage.getItem('sb_daily_slot');
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.date === this._getBostonDateStr()
        && Number.isInteger(parsed.slot) && parsed.slot > 0) {
        return parsed.slot;
      }
    } catch {
      // Corrupt entry: treat as no remembered slot for today.
    }
    return null;
  };

  p._rememberDailySlot = function (slot) {
    if (!Number.isInteger(slot) || slot <= 0) return;
    safeStorage.setItem('sb_daily_slot', JSON.stringify({
      date: this._getBostonDateStr(),
      slot,
    }));
  };

  // First unsolved slot (1-indexed) in today's daily set, falling back to 1
  // (Beginner) when none or all are solved.
  p._firstUnsolvedDailySlot = async function (daily) {
    const solved = new Set(this._deps?.storageManager?.getSolvedList?.() ?? []);
    if (solved.size === 0) return 1;
    for (let i = 0; i < daily.length; i++) {
      const id = daily[i]._cachedId ?? await this.computePuzzleId(daily[i]);
      daily[i]._cachedId = id;
      if (!solved.has(id)) return i + 1;
    }
    return 1;
  };

  // Get today's date in the Boston timezone as an ISO-like YYYY-MM-DD string.
  p._getBostonDateStr = function () {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());
  };

  // Check if today is Sunday in the Boston timezone.
  p.isSunday = function () {
    const day = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      weekday: 'short',
    }).format(new Date());
    return day === 'Sun';
  };

  // Calculate today's stable puzzle index from the Unix epoch.
  p.getDailyPuzzleIndex = function (total) {
    const midnightBoston = new Date(this._getBostonDateStr()).getTime();
    const msPerDay = 24 * 60 * 60 * 1000;
    const daysSinceEpoch = Math.floor(midnightBoston / msPerDay);

    return daysSinceEpoch % total;
  };

  // --- Parsing ---

  // Parse CSV puzzle data into an array of puzzle objects. Requires a header
  // row (first non-comment line starting with "name") -- headerless CSVs
  // aren't supported.
  p.parseCsv = function (text) {
    const lines = text.split('\n');
    const puzzles = [];
    let id = 1;
    let headers = [];
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const cols = line.split(',');
      if (cols[0] === 'name') {
        headers = cols.map(c => c.trim());
        continue;
      }
      if (headers.length === 0) continue;

      const rowObj = {};
      headers.forEach((h, idx) => {
        rowObj[h] = cols[idx] ? cols[idx].trim() : '';
      });

      if (!rowObj.name || !rowObj.N || !rowObj.solution) continue;

      const boards = [];
      const boardKeys = Object.keys(rowObj)
        .filter(k => k.toLowerCase().startsWith('board'))
        .sort((a, b) => {
          const numA = parseInt(a.replace(/\D/g, ''), 10) || 0;
          const numB = parseInt(b.replace(/\D/g, ''), 10) || 0;
          return numA - numB;
        });

      boardKeys.forEach(k => {
        if (rowObj[k]) {
          boards.push(rowObj[k]);
        }
      });

      if (boards.length === 0) continue;

      puzzles.push({
        id: id++,
        name: rowObj.name,
        N: parseInt(rowObj.N, 10),
        boards,
        board1: boards[0] || '',
        board2: boards[1] || '',
        solution: rowObj.solution,
        tier: rowObj.tier || ''
      });
    }
    return puzzles;
  };

  // --- Hashing ---

  // Generate a stable 16-character hash of the puzzle configuration.
  p.computePuzzleId = async function (puzzleData) {
    const stable = JSON.stringify({
      boards: puzzleData.boards || [puzzleData.board1, puzzleData.board2],
      solution: puzzleData.solution,
    });
    const hashBuffer = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(stable)
    );
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    return hashHex.slice(0, 16);
  };

  // --- Loading ---

  // A cached book, marked as the most recently used; undefined if not cached.
  p._cachedBook = function (key) {
    const puzzles = this.puzzleCache.get(key);
    if (puzzles) {
      this.puzzleCache.delete(key);
      this.puzzleCache.set(key, puzzles);
    }
    return puzzles;
  };

  // Cache a parsed book, dropping the least recently used ones past the limit
  // (and any earlier day's daily set). The book on screen stays alive through
  // this.loadedPuzzles either way.
  p._cacheBook = function (key, puzzles) {
    this.puzzleCache.delete(key);
    this.puzzleCache.set(key, puzzles);
    if (key.startsWith('daily_')) {
      for (const k of [...this.puzzleCache.keys()]) {
        if (k !== key && k.startsWith('daily_')) this.puzzleCache.delete(k);
      }
    }
    while (this.puzzleCache.size > MAX_CACHED_BOOKS) {
      this.puzzleCache.delete(this.puzzleCache.keys().next().value);
    }
  };

  // A newer load supersedes older ones still awaiting a fetch or hash: each
  // takes a token up front and bails out if it is no longer the latest.
  p._nextLoadToken = function () {
    return (this._loadToken = (this._loadToken || 0) + 1);
  };

  // Point the puzzle number box (and "of N" label) at puzzle `num` of `total`.
  p._setPuzzleCounter = function (num, total) {
    const puzInput = document.getElementById('puzzle-input');
    puzInput.max = total;
    puzInput.value = num;
    document.getElementById('puzzle-count-label').textContent = `of ${total}`;
    // Tracked separately from puzInput.value -- see stepPuzzle (input.js) for
    // why the box's live text isn't a safe stand-in for "the puzzle actually
    // on screen".
    this.currentPuzzleNum = num;
  };

  // Load a category by ID and target puzzle index.
  p.loadCategory = async function (catId, targetPuz) {
    const token = this._nextLoadToken();
    if (this.isDailyCategory(catId)) {
      await this.loadDailyCategory(targetPuz ?? null, token);
      return;
    }
    const requestedPuz = targetPuz ?? 1;

    let puzzles = this._cachedBook(catId);
    if (!puzzles) {
      puzzles = this.parseCsv(await fetchCsvText(`data/${catId}.csv`));
      if (puzzles.length === 0) throw new Error(`Category ${catId} has no puzzles`);
      this._cacheBook(catId, puzzles);
    }
    if (this._loadToken !== token) return;

    const total = puzzles.length;
    if (total === 0) throw new Error(`Category ${catId} has no puzzles`);
    const clampedPuz = Math.max(1, Math.min(requestedPuz, total));

    await this.loadPuzzle(puzzles[clampedPuz - 1], catId, token);
    if (this._loadToken !== token) return;

    this.loadedPuzzles = puzzles;
    this._setPuzzleCounter(clampedPuz, total);
  };

  // Load today's daily puzzles from all tiers (including expert on Sundays).
  // When targetSlot is null/undefined, picks today's first unsolved tier
  // (Beginner if none are solved yet).
  p.loadDailyCategory = async function (targetSlot = null, token = this._nextLoadToken()) {
    // Keyed by date (not a fixed 'daily' key) so a tab left open across
    // midnight fetches fresh puzzles instead of reusing yesterday's cache.
    const cacheKey = `daily_${this._getBostonDateStr()}`;
    let daily = this._cachedBook(cacheKey);
    if (!daily) {
      const isSunday = this.isSunday();

      const fetches = [
        fetchCsvText('data/daily_beginner.csv'),
        fetchCsvText('data/daily_medium.csv'),
        fetchCsvText('data/daily_hard.csv'),
        ...(isSunday ? [fetchCsvText('data/daily_expert.csv')] : []),
      ];
      const texts = await Promise.all(fetches);

      const tierDefs = [
        { label: 'Beginner', text: texts[0] },
        { label: 'Medium',   text: texts[1] },
        { label: 'Hard',     text: texts[2] },
        ...(isSunday ? [{ label: 'Expert', text: texts[3] }] : []),
      ];

      daily = tierDefs.map(({ label, text }) => {
        const puzzles = this.parseCsv(text);
        return {
          ...puzzles[this.getDailyPuzzleIndex(puzzles.length)],
          dailyLabel: label,
        };
      });

      this._cacheBook(cacheKey, daily);
    }
    if (this._loadToken !== token) return;

    const resolvedSlot = targetSlot ?? await this._firstUnsolvedDailySlot(daily);
    if (this._loadToken !== token) return;

    this.loadedPuzzles = daily;
    const total = this.loadedPuzzles.length;
    const clampedSlot = Math.max(1, Math.min(resolvedSlot, total));
    this._setPuzzleCounter(clampedSlot, total);

    await this.loadPuzzle(this.loadedPuzzles[clampedSlot - 1], 'daily', token);
  };
}
