import { makeMark } from './constants.js';
import { safeStorage, readStoredJson } from './safe-storage.js';

const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);

// --- Whose progress is on this browser ---
//
// Saved progress belongs to whichever account it was last synced with. When a
// different account signs in, the player chooses between merging it into the
// new account and setting it aside (renamed, never deleted) until its owner
// signs in again.
const PROGRESS_PREFIXES = ['sb_solved', 'sb_solve_times', 'sb_elapsed_times', 'sb_v2_state_', 'sb_hl_', 'sb_dr_', 'sb_cleared_at', 'sb_pending_clear'];
const OWNER_KEY = 'sb_owner';              // uid the progress here belongs to
const CLEARED_KEY = 'sb_cleared_at';       // the cloud's clearedAt as of the last sync
const PENDING_CLEAR_KEY = 'sb_pending_clear'; // local Clear saves waiting to reach the cloud
const EPOCH_KEY = 'sb_data_epoch';         // changes to tell other tabs the progress was replaced

// The prefix tests also catch the `_corrupt` copies readStoredJson keeps.
const isProgressKey = (key) => PROGRESS_PREFIXES.some((prefix) => key.startsWith(prefix));
const asidePrefix = (uid) => `sb_aside:${uid}:`;

// Anything the player would miss: solves, marks on a board, or colors.
function hasProgress() {
  return safeStorage.keys().some((key) => {
    if (key === 'sb_solved') return safeStorage.getItem(key) !== '[]';
    if (key.startsWith('sb_v2_state_')) return /[S.]/.test(safeStorage.getItem(key));
    return key.startsWith('sb_hl_');
  });
}

function dropProgress() {
  for (const key of safeStorage.keys().filter(isProgressKey)) safeStorage.removeItem(key);
}

// Renames a saved value. The original goes only once the copy is stored, so a
// full quota can't lose it.
function moveKey(from, to, value = safeStorage.getItem(from)) {
  if (!safeStorage.trySetItem(to, value)) return false;
  safeStorage.removeItem(from);
  return true;
}

// False if storage wouldn't take it all, in which case it's all put back.
function setProgressAside(uid) {
  for (const key of safeStorage.keys().filter(isProgressKey)) {
    if (!moveKey(key, asidePrefix(uid) + key)) {
      restoreProgress(uid);
      return false;
    }
  }
  return true;
}

// Brings back whatever was set aside for `uid`, combining it with anything
// already there. True if there was something.
function restoreProgress(uid) {
  const prefix = asidePrefix(uid);
  let restored = false;
  for (const key of safeStorage.keys()) {
    if (!key.startsWith(prefix)) continue;
    const name = key.slice(prefix.length);
    const value = combineSaved(name, safeStorage.getItem(name), safeStorage.getItem(key));
    if (moveKey(key, name, value)) restored = true;
  }
  return restored;
}

function combineSaved(name, current, other) {
  if (current === null) return other;
  try {
    if (name === 'sb_solved') return JSON.stringify([...new Set([...JSON.parse(current), ...JSON.parse(other)])]);
    if (name === 'sb_solve_times') {
      const merged = { ...JSON.parse(other) };
      for (const [id, t] of Object.entries(JSON.parse(current))) {
        const prev = merged[id];
        if (typeof prev !== 'number' || prev <= 0 || (typeof t === 'number' && t > 0 && t < prev)) {
          merged[id] = t;
        }
      }
      return JSON.stringify(merged);
    }
    if (name === 'sb_elapsed_times') {
      return JSON.stringify({ ...JSON.parse(other), ...JSON.parse(current) });
    }
  } catch {
    // Unreadable: keep what's current.
  }
  return current;
}

// Firebase configuration.
const firebaseConfig = {
  apiKey: "AIzaSyB0a0ypQx03ZtyYlJ9EvBD0cJqryRqDINA",
  authDomain: "multiverse-star-battle.firebaseapp.com",
  projectId: "multiverse-star-battle",
  storageBucket: "multiverse-star-battle.firebasestorage.app",
  messagingSenderId: "125582722457",
  appId: "1:125582722457:web:76e185dca1bbec297d7f08"
};

// Initialize Firebase, if the SDK actually loaded. If it didn't — e.g. the
// page loaded offline (a flight, a dead connection, a CDN outage) before
// these scripts were ever cached — `firebase` is undefined, and letting
// this throw here would crash the entire module graph (script.js imports
// this file, so nothing in the game would run at all). Instead, fall back
// to local-only mode: everything in this file that touches localStorage
// still works fine; only cross-device cloud sync is unavailable.
const firebaseAvailable = typeof firebase !== 'undefined';
let db = null;
let auth = null;
if (firebaseAvailable) {
  try {
    firebase.initializeApp(firebaseConfig);
    db = firebase.firestore();
    auth = firebase.auth();
  } catch (err) {
    console.warn("Firebase failed to initialize; continuing in local-only mode.", err);
  }
}

class StorageManager {
  constructor() {
    this.user = null;
    this.onAuthChangeCallback = null;
    this.onCloudDataLoadedCallback = null;
    this.onDataReplacedCallback = null;
    this.onAccountMismatchCallback = null;
    this.onSwitchFailedCallback = null;
    this._awaitingUi = false;
    this._loadCaches();

    if (typeof window !== 'undefined') {
      window.addEventListener?.('storage', (e) => {
        if (e.key === EPOCH_KEY) this._reloadReplacedData();
      });
    }

    // Clean up obsolete uncompressed save data.
    for (const key of safeStorage.keys()) {
      if (key.startsWith('sb_state_')) safeStorage.removeItem(key);
    }

    if (auth) {
      auth.onAuthStateChanged(user => {
        this.user = user;
        if (this.onAuthChangeCallback) this.onAuthChangeCallback(user);
        if (user) {
          this._connectAccount();
        }
      });

      // Handle redirect sign-in callback.
      auth.getRedirectResult().catch(error => {
        console.error("Redirect sign-in error", error);
      });
    }
  }

  setCallbacks({ onAuthChange, onCloudDataLoaded, onDataReplaced, onAccountMismatch, onSwitchFailed }) {
    this.onAuthChangeCallback = onAuthChange;
    this.onCloudDataLoadedCallback = onCloudDataLoaded;
    this.onDataReplacedCallback = onDataReplaced;
    this.onAccountMismatchCallback = onAccountMismatch;
    this.onSwitchFailedCallback = onSwitchFailed;
    if (this.user && onAuthChange) onAuthChange(this.user);
    if (this._awaitingUi) {
      this._awaitingUi = false;
      this._connectAccount();
    }
  }

  async signIn() {
    if (!auth) {
      console.warn("Cloud sign-in is unavailable right now (Firebase didn't load).");
      return;
    }
    const provider = new firebase.auth.GoogleAuthProvider();
    try {
      await auth.signInWithPopup(provider);
    } catch (error) {
      console.error("Sign-in error", error);
    }
  }

  async signOut() {
    if (!auth) return;
    try {
      await auth.signOut();
    } catch (error) {
      console.error("Sign-out error", error);
    }
  }

  // --- Serialization ---
  _serializeState(stateArray) {
    if (!stateArray) return null;
    return stateArray.map(cell => {
      if (cell === 'star') return 'S';
      if (cell === 'dot') return '.';
      return '-';
    }).join('');
  }

  _deserializeState(stateString) {
    if (!stateString) return null;
    return stateString.split('').map(char => {
      if (char === 'S') return 'star';
      if (char === '.') return 'dot';
      return 'none';
    });
  }

  // --- Local Storage ---
  _loadCaches() {
    this._solvedCache = readStoredJson('sb_solved', Array.isArray, []);
    // Solve times and in-progress elapsed times are local-only: unlike
    // _solvedCache, they are never pushed to or pulled from Firestore.
    this._solveTimesCache = readStoredJson('sb_solve_times', isPlainObject, {});
    this._elapsedTimesCache = readStoredJson('sb_elapsed_times', isPlainObject, {});
  }

  // The saved progress changed wholesale: reread it and have the game reload.
  _reloadReplacedData() {
    this._loadCaches();
    this.onDataReplacedCallback?.();
  }

  _tellOtherTabs() {
    const prev = Number(safeStorage.getItem(EPOCH_KEY)) || 0;
    safeStorage.setItem(EPOCH_KEY, String(Math.max(Date.now(), prev + 1)));
  }

  getSolvedList() {
    return [...this._solvedCache];
  }

  getPuzzleState(puzzleId) {
    const state = safeStorage.getItem(`sb_v2_state_${puzzleId}`);
    return state ? this._deserializeState(state) : null;
  }

  savePuzzleState(puzzleId, stateArray) {
    safeStorage.setItem(`sb_v2_state_${puzzleId}`, this._serializeState(stateArray));
  }

  // --- Dot provenance (local-only; never synced to the cloud) ---
  //
  // The game records WHY each dot exists (rules.js) so removing a star can
  // retract just the dots that star alone justified. Only the board (stars and
  // dots) is saved above, so on reload that record is rebuilt from the board
  // (stars next to a dot, a row/column/region at quota) -- except for the one
  // fact the board can't tell you: which dots the player placed by hand, and
  // so must never be retracted. This saves the opposite list, the dots that
  // were placed ONLY automatically, as { v: 1, s: <board string it belongs
  // to>, a: [cell indices] }. A record whose board string no longer matches the
  // saved board (an older cached copy of the app saved the board without
  // updating it, or another tab did) is ignored, and every dot then counts as
  // the player's own -- the safe default, and what a puzzle with no record
  // (every game saved before this existed) gets.
  getAutoDots(puzzleId, stateArray) {
    try {
      const raw = safeStorage.getItem(`sb_dr_${puzzleId}`);
      if (!raw) return null;
      const rec = JSON.parse(raw);
      if (rec?.v !== 1 || rec.s !== this._serializeState(stateArray) || !Array.isArray(rec.a)) return null;
      return rec.a.filter(Number.isInteger);
    } catch {
      return null;
    }
  }

  saveAutoDots(puzzleId, stateArray, autoDots) {
    const key = `sb_dr_${puzzleId}`;
    if (!stateArray || autoDots.length === 0) {
      safeStorage.removeItem(key);
      return;
    }
    safeStorage.setItem(key, JSON.stringify({ v: 1, s: this._serializeState(stateArray), a: autoDots }));
  }

  // --- Cell colors (local-only; never synced to the cloud) ---

  // Saved as '2:' then two chars per cell: '--' for no mark, else the mark
  // (color + texture packed into one number, see constants.js) zero-padded to
  // two digits. Two older formats still load: the first release saved ONE
  // digit per cell (the color index), and a short-lived second one saved two
  // digits per cell with the texture as color + 10 * texture, texture 0 being
  // the plain color.
  getHighlights(puzzleId, length) {
    const str = safeStorage.getItem(`sb_hl_${puzzleId}`);
    if (!str) return null;
    if (str.startsWith('2:')) {
      if (str.length !== 2 + 2 * length) return null;
      return Array.from({ length }, (_, i) => {
        const pair = str.slice(2 + 2 * i, 4 + 2 * i);
        return pair === '--' ? null : Number(pair);
      });
    }
    if (str.length === length) {
      return str.split('').map(ch => (ch === '-' ? null : makeMark(Number(ch), null)));
    }
    if (str.length === 2 * length) {
      return Array.from({ length }, (_, i) => {
        const pair = str.slice(2 * i, 2 * i + 2);
        if (pair === '--') return null;
        const v = Number(pair);
        const texture = Math.floor(v / 10);
        return makeMark(v % 10, texture ? texture - 1 : null);
      });
    }
    return null;
  }

  saveHighlights(puzzleId, highlights) {
    const body = highlights.map(h => (h == null ? '--' : String(h).padStart(2, '0'))).join('');
    if (/^(--)*$/.test(body)) safeStorage.removeItem(`sb_hl_${puzzleId}`);
    else safeStorage.setItem(`sb_hl_${puzzleId}`, `2:${body}`);
  }

  markPuzzleSolved(puzzleId) {
    if (!this._solvedCache.includes(puzzleId)) {
      this._solvedCache.push(puzzleId);
      safeStorage.setItem('sb_solved', JSON.stringify(this._solvedCache));
      
      // Push the solved delta to Firestore.
      if (this._ownsLocalData()) {
        db.collection('users').doc(this.user.uid).set({
          solved: firebase.firestore.FieldValue.arrayUnion(puzzleId)
        }, { merge: true }).catch(err => console.error("Error pushing solve to cloud", err));
      }
    }
  }

  // --- Solve Times (local-only; never synced to the cloud) ---

  // Get the best recorded solve time (in seconds) for a puzzle, or null if none.
  getSolveTime(puzzleId) {
    const val = this._solveTimesCache[puzzleId];
    return typeof val === 'number' ? val : null;
  }

  // Persist a solve time only if it beats (is lower than) any previously
  // recorded time for this puzzle. A stored 0 isn't a real solve time — it
  // means no time was ever recorded (e.g. solved before the timer feature
  // existed, or solved on another device) — so it's always overwritten.
  saveSolveTime(puzzleId, seconds) {
    const existing = this._solveTimesCache[puzzleId];
    if (typeof existing === 'number' && existing > 0 && existing <= seconds) return;
    this._solveTimesCache[puzzleId] = seconds;
    safeStorage.setItem('sb_solve_times', JSON.stringify(this._solveTimesCache));
  }

  // --- In-progress Timer (local-only; never synced to the cloud) ---

  // Get the saved in-progress elapsed time (in seconds) for an unsolved puzzle.
  getElapsedTime(puzzleId) {
    const val = this._elapsedTimesCache[puzzleId];
    return typeof val === 'number' ? val : null;
  }

  // Persist the current in-progress elapsed time for an unsolved puzzle.
  saveElapsedTime(puzzleId, seconds) {
    this._elapsedTimesCache[puzzleId] = seconds;
    safeStorage.setItem('sb_elapsed_times', JSON.stringify(this._elapsedTimesCache));
  }

  // Clear a puzzle's in-progress elapsed time (e.g. once it's been solved).
  clearElapsedTime(puzzleId) {
    if (puzzleId in this._elapsedTimesCache) {
      delete this._elapsedTimesCache[puzzleId];
      safeStorage.setItem('sb_elapsed_times', JSON.stringify(this._elapsedTimesCache));
    }
  }

  async clearAllPuzzleData() {
    const syncing = this._ownsLocalData();
    const lastCleared = Math.max(
      Number(safeStorage.getItem(CLEARED_KEY)) || 0,
      Number(safeStorage.getItem(PENDING_CLEAR_KEY)) || 0,
    );
    dropProgress();
    this._loadCaches();
    // Signed out, an emptied browser is nobody's.
    if (!this.user) safeStorage.removeItem(OWNER_KEY);

    let cloudCleared = true;
    if (syncing) {
      // Always later than the last one, whatever this device's clock says.
      const clearedAt = Math.max(Date.now(), lastCleared + 1);
      safeStorage.setItem(CLEARED_KEY, String(clearedAt));
      // Write-ahead: record the pending clear BEFORE touching Firestore so a
      // tab reload while offline (when the compat SDK keeps set() pending) can
      // never drop it and resurrect stale cloud solves on reconnect.
      safeStorage.setItem(PENDING_CLEAR_KEY, String(clearedAt));
      cloudCleared = await this._clearCloud(clearedAt);
      if (cloudCleared) {
        safeStorage.removeItem(PENDING_CLEAR_KEY);
      }
    }
    this._tellOtherTabs();
    return { cloudCleared };
  }

  // --- Cloud Sync ---

  // True while signed in and the progress saved here is this account's to sync
  // (or not yet anyone's).
  _ownsLocalData() {
    if (!this.user) return false;
    const owner = safeStorage.getItem(OWNER_KEY);
    return owner === null || owner === this.user.uid;
  }

  // Runs on sign-in. Progress another account left here isn't merged into this
  // one without asking.
  async _connectAccount() {
    const user = this.user;
    if (!user) return;
    const owner = safeStorage.getItem(OWNER_KEY);
    const changingHands = owner !== null && owner !== user.uid;
    let choice = 'switch';
    if (changingHands && hasProgress()) {
      if (!this.onAccountMismatchCallback) {
        this._awaitingUi = true; // setCallbacks runs us again
        return;
      }
      choice = await this.onAccountMismatchCallback(user);
      if (this.user !== user) return;
      if (choice !== 'switch' && choice !== 'merge') {
        await this.signOut();
        return;
      }
    }

    let replaced = false;
    if (changingHands && choice === 'switch') {
      if (!setProgressAside(owner)) {
        this.onSwitchFailedCallback?.();
        await this.signOut();
        return;
      }
      replaced = true;
    }
    safeStorage.setItem(OWNER_KEY, user.uid);
    // Drop the previous owner's pending clear BEFORE restoring this user's
    // set-aside progress, so Account A's offline Clear saves can never wipe
    // Account B's cloud data on Merge.
    if (changingHands && choice === 'merge') {
      safeStorage.removeItem(PENDING_CLEAR_KEY);
    }
    // Also finishes a switch that was interrupted.
    if (restoreProgress(user.uid)) replaced = true;
    // Merged progress has never been synced with this account, so an earlier
    // Clear saves there mustn't wipe it.
    if (changingHands && choice === 'merge') safeStorage.removeItem(CLEARED_KEY);
    if (replaced) {
      this._tellOtherTabs();
      this._reloadReplacedData();
    }
    await this._syncFromCloud();
  }

  async _syncFromCloud() {
    const user = this.user;
    if (!this._ownsLocalData()) return;
    try {
      const docRef = db.collection('users').doc(user.uid);
      const docSnap = await docRef.get();
      // The account may have changed while we waited.
      if (this.user !== user || !this._ownsLocalData()) return;
      const data = docSnap.exists ? docSnap.data() : {};

      // Clear saves on another device since this one last synced: the progress
      // here goes too, rather than flowing back up. Conversely, if this device
      // cleared saves while offline, finish pushing that clear before pulling
      // stale cloud solves back.
      let clearedAt = data.clearedAt || 0;
      let cloudSolved = data.solved || [];
      const pendingClear = Number(safeStorage.getItem(PENDING_CLEAR_KEY)) || 0;
      if (pendingClear > 0) {
        if (clearedAt >= pendingClear) {
          safeStorage.removeItem(PENDING_CLEAR_KEY);
        } else {
          const ok = await this._clearCloud(pendingClear);
          if (this.user !== user || !this._ownsLocalData()) return;
          if (!ok) return; // stay local-only until the clear reaches the cloud
          safeStorage.removeItem(PENDING_CLEAR_KEY);
          clearedAt = pendingClear;
          cloudSolved = [];
        }
      }
      const lastSeen = safeStorage.getItem(CLEARED_KEY);
      const cleared = lastSeen !== null && clearedAt > Number(lastSeen);
      if (cleared) {
        dropProgress();
        this._loadCaches();
      }
      safeStorage.setItem(CLEARED_KEY, String(clearedAt));

      // Merge solved puzzle history. The two directions are independent: the
      // cloud can have solves we lack, and we can have solves it lacks (made
      // while signed out, or before an offline write reached it).
      const mergedSolved = [...new Set([...this._solvedCache, ...cloudSolved])];
      if (this._solvedCache.length !== mergedSolved.length) {
        this._solvedCache = mergedSolved;
        safeStorage.setItem('sb_solved', JSON.stringify(this._solvedCache));
      }

      if (cleared) {
        this._tellOtherTabs();
        this._reloadReplacedData();
      } else {
        this.onCloudDataLoadedCallback?.();
      }

      if (mergedSolved.length > new Set(cloudSolved).size) {
        this._syncToCloud();
      }
    } catch (error) {
      // Firebase is unavailable. Log the error but do NOT call onCloudDataLoadedCallback —
      // the game should already be running on local data, so retriggering loadProgress
      // on a potentially uninitialized puzzle would cause crashes.
      console.warn("Cloud sync unavailable; continuing with local data only.", error);
    }
  }

  async _syncToCloud() {
    if (!this._ownsLocalData() || this._solvedCache.length === 0) return;
    try {
      await db.collection('users').doc(this.user.uid).set({
        solved: firebase.firestore.FieldValue.arrayUnion(...this._solvedCache)
      }, { merge: true });
    } catch (error) {
      console.error("Error syncing to cloud", error);
    }
  }

  // clearedAt tells the account's other devices to drop their copies.
  // The Firebase compat SDK keeps set() pending indefinitely while offline, so
  // fast-path on navigator.onLine === false and bound the wait with a timeout
  // so Clear saves never hangs the UI (PENDING_CLEAR_KEY retries on reconnect).
  async _clearCloud(clearedAt, timeoutMs = 4000) {
    if (!db || !this.user) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
    let timer;
    try {
      const write = db.collection('users').doc(this.user.uid)
        .set({ solved: [], clearedAt }, { merge: true })
        .then(() => true);
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
        timer.unref?.();
      });
      return await Promise.race([write, timeout]);
    } catch (error) {
      console.error("Error clearing cloud data", error);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}

// Expose as an ES module export
export const storageManager = new StorageManager();
