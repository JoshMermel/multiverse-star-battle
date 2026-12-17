// localStorage that never throws. Reads and writes can fail outright (storage
// blocked by the browser, a full quota -- which this app shares with every
// other app on the domain), and none of that should stop the game being
// playable.
//
// A write that fails is kept in memory instead and read back from there, so
// settings and progress still behave for as long as the page stays open. The
// first failure is logged to the console, and onSaveFailure's listener lets
// the game tell the player.

// Key -> value that couldn't be written (null: a removal that failed).
const unsaved = new Map();
let warned = false;

let saveFailed = false;
let saveFailureListener = null;

function noteSaveFailure(err) {
  saveFailed = true;
  warnOnce(err);
  saveFailureListener?.();
}

function warnOnce(err) {
  if (warned) return;
  warned = true;
  console.warn("Browser storage isn't working; changes will only last until the page is closed.", err);
}

export const safeStorage = {
  getItem(key) {
    if (unsaved.has(key)) return unsaved.get(key);
    try {
      return localStorage.getItem(key);
    } catch (err) {
      warnOnce(err);
      return null;
    }
  },

  setItem(key, value) {
    if (!this.trySetItem(key, value)) unsaved.set(key, String(value));
  },

  // Writes only if storage will take it: false means nothing changed.
  trySetItem(key, value) {
    try {
      localStorage.setItem(key, value);
      unsaved.delete(key);
      return true;
    } catch (err) {
      noteSaveFailure(err);
      return false;
    }
  },

  // True once any write or removal has failed.
  get saveFailed() {
    return saveFailed;
  },

  // `listener` is called after each failure from now on.
  onSaveFailure(listener) {
    saveFailureListener = listener;
  },

  removeItem(key) {
    try {
      localStorage.removeItem(key);
      unsaved.delete(key);
    } catch (err) {
      unsaved.set(key, null);
      noteSaveFailure(err);
    }
  },

  // Every key that currently holds a value.
  keys() {
    const found = new Set();
    try {
      for (let i = 0; i < localStorage.length; i++) found.add(localStorage.key(i));
    } catch (err) {
      warnOnce(err);
    }
    for (const [key, value] of unsaved) {
      if (value === null) found.delete(key);
      else found.add(key);
    }
    return [...found];
  },
};

// The JSON value saved under `key`, or `fallback` if there is none or it is
// unusable (unparseable, or rejected by `isValid`). An unusable value is first
// copied to `<key>_corrupt`, since the next save will overwrite the original.
export function readStoredJson(key, isValid, fallback) {
  const raw = safeStorage.getItem(key);
  if (raw === null) return fallback;
  try {
    const value = JSON.parse(raw);
    if (isValid(value)) return value;
  } catch {
    // Handled below, like any other unusable value.
  }
  console.warn(`Ignoring unreadable saved data in '${key}'; a copy is kept in '${key}_corrupt'.`);
  safeStorage.setItem(`${key}_corrupt`, raw);
  return fallback;
}
