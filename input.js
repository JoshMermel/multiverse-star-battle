// Mixin for binding DOM input events and setting up UI controls.

import { CELL } from './constants.js';
import { safeStorage } from './safe-storage.js';
import { parseChangelog, unseenSections, renderMarkdown } from './changelog.js';
import { setupOfflineDownload } from './offline.js';
import { sound } from './sound.js';

// Compute jump pills for the browse modal:
// - Multi-section books (> 1 tier section and > 60 puzzles): one pill per section header.
// - Single-section (or untiered) books (> 100 puzzles): count-range pills
//   (steps of 100 up to 600 puzzles, steps of 200 above 600).
// - Smaller books: no jump bar.
export function computeBrowseJumps(puzzles) {
  if (!puzzles?.length) return [];
  const sections = [];
  let cur = null;
  for (let i = 0; i < puzzles.length; i++) {
    const tier = puzzles[i].tier || null;
    if (tier && tier !== cur) {
      cur = tier;
      sections.push({ label: tier, index: i });
    }
  }
  if (sections.length > 1 && puzzles.length > 60) {
    return sections.map(s => ({ label: s.label, targetKind: 'section', index: s.index }));
  }
  if (puzzles.length > 100) {
    const step = puzzles.length > 600 ? 200 : 100;
    const jumps = [];
    for (let k = 0; k < puzzles.length; k += step) {
      jumps.push({ label: `${k + 1}–${Math.min(puzzles.length, k + step)}`, targetKind: 'tile', index: k });
    }
    return jumps;
  }
  return [];
}

// The <option> for book `value` in the hidden book <select>, if any.
function findCategoryOption(catSelect, value) {
  return Array.from(catSelect.options).find(o => o.value === value);
}

// Keyboard focus for a modal dialog. enter() moves focus into the dialog
// (remembering where it came from); leave() puts it back. Tab and Shift+Tab
// cycle within the dialog while it is open, so focus can't wander onto the
// page behind it.
function modalFocus(modal) {
  const box = modal.querySelector('.modal-box');
  box.tabIndex = -1; // focusable by script, not by Tab
  let opener = null;

  const focusable = () => [...box.querySelectorAll(
    'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])'
  )].filter(el => !el.disabled && el.getClientRects().length > 0);

  modal.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const items = focusable();
    if (items.length === 0) { e.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === box)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  });

  return {
    enter() {
      if (!modal.contains(document.activeElement)) opener = document.activeElement;
      box.focus({ preventScroll: true });
    },
    leave() {
      // The opener may have been hidden or removed meanwhile (a modal that
      // hands over to another one): then there is nowhere to return to.
      if (opener?.isConnected && !opener.closest('.modal-hidden')) opener.focus({ preventScroll: true });
      opener = null;
    },
  };
}

export function applyInput(GameClass) {
  const p = GameClass.prototype;

  // --- Controls ---

  // Set up event handlers for control buttons.
  p.setupControls = function () {
    // Each control has a twin in the bottom bar (see index.html's
    // #controls-bottom, shown only when "Button placement" is "Top & bottom"),
    // so bind by role class rather than a single id.
    document.querySelectorAll('.ctrl-undo').forEach(btn => btn.onclick = () => this.undo());
    document.querySelectorAll('.ctrl-redo').forEach(btn => btn.onclick = () => this.redo());
    document.querySelectorAll('.ctrl-check').forEach(btn => btn.onclick = () => this.checkCorrectness());
    document.querySelectorAll('.ctrl-hint').forEach(btn => btn.onclick = () => this.getHint());
    this.setupHighlightPalette();
    this.setupBrowseModal();
    this.setupBookPicker();
    this.setupSettings();
    this.setupKeybindingsModal();
    this.setupPrintModal();
    this.setupAuth();
  };

  p.setupAuth = function () {
    const { storageManager } = this._deps;
    const authBtn = document.getElementById('auth-btn');

    const updateAuthBtn = (user) => {
      authBtn.textContent = user ? 'Sign Out' : 'Sign In';
    };

    // The prompt shown when a different account's progress is on this browser.
    // Closing it any way but by choosing signs out, which changes nothing.
    const accountModal = document.getElementById('account-modal');
    const accountFocus = modalFocus(accountModal);
    let answerAccountPrompt = null;
    const answer = (choice) => {
      if (!answerAccountPrompt) return;
      const resolve = answerAccountPrompt;
      answerAccountPrompt = null;
      this._persistTimerProgress(); // before the answer can set it aside
      accountModal.classList.add('modal-hidden');
      accountFocus.leave();
      resolve(choice);
    };
    accountModal.querySelectorAll('[data-choice]').forEach(btn => btn.onclick = () => answer(btn.dataset.choice));
    accountModal.addEventListener('click', e => { if (e.target === accountModal) answer('cancel'); });
    // Capture phase so this runs before #settings-modal's bubbling Escape
    // handler (which is registered earlier by setupSettings).
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !accountModal.classList.contains('modal-hidden')) {
        e.stopImmediatePropagation();
        e.stopPropagation();
        answer('cancel');
      }
    }, true);

    storageManager.setCallbacks({
      onAuthChange: (user) => {
        answer('cancel'); // a prompt for the previous sign-in is moot
        updateAuthBtn(user);
      },
      onCloudDataLoaded: () => this.refreshAfterCloudSync(),
      onDataReplaced: () => this.reloadAfterDataReplaced(),
      onAccountMismatch: (user) => new Promise((resolve) => {
        document.getElementById('account-name').textContent = user.email || user.displayName || 'this account';
        answerAccountPrompt = resolve;
        accountModal.classList.remove('modal-hidden');
        accountFocus.enter();
      }),
      onSwitchFailed: () => this.showToast("Couldn't switch accounts: browser storage is full. You've been signed out.", 'error', 6000)
    });

    authBtn.onclick = () => {
      if (storageManager.user) {
        storageManager.signOut();
      } else {
        storageManager.signIn();
      }
    };
  };

  // --- Modals ---

  // Set up open/close behavior for a modal and return control handles.
  p.setupModal = function (modalId, { onConfirm } = {}) {
    const modal = document.getElementById(modalId);
    const focus = modalFocus(modal);
    const close = () => {
      modal.classList.add('modal-hidden');
      focus.leave();
    };
    const open = () => {
      modal.classList.remove('modal-hidden');
      focus.enter();
    };

    modal.querySelectorAll('[data-close]').forEach(btn => btn.onclick = close);
    modal.addEventListener('click', e => { if (e.target === modal) close(); });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !modal.classList.contains('modal-hidden')) close();
    });
    if (onConfirm) {
      document.getElementById(`${modalId}-confirm-btn`).onclick = () => {
        close();
        onConfirm();
      };
    }
    return { open, close };
  };

  // Set up help modal behavior.
  p.setupHelpModal = function () {
    const { open } = this.setupModal('help-modal');
    document.getElementById('help-btn').onclick = open;

    // Auto-open the help modal the very first time a user visits, then
    // remember that they've seen it so it won't pop up again.
    // Remembered so the changelog popup (setupChangelogModal) can skip
    // first-time visitors, who already have the help modal to read.
    this._isFirstVisit = !safeStorage.getItem('has-seen-help-modal');
    if (this._isFirstVisit) {
      safeStorage.setItem('has-seen-help-modal', 'true');
      open();
    }
  };

  // --- Changelog ("What's new") ---
  //
  // changelog.md is fetched on every visit (revalidated, so a fresh deploy
  // is picked up immediately); its `## ` headings are compared against the
  // list this browser has already shown ('changelog-seen' in localStorage).
  // Any unseen entries pop up in a modal, then count as seen. First-time
  // visitors are marked as caught up silently -- they get the help modal
  // instead. A returning visitor with no stored list (i.e. everyone, the
  // first time this ships) sees the newest few entries. The help modal's
  // "What's new" link reopens it on demand. Offline / missing file: no-op.
  const CHANGELOG_SEEN_KEY = 'changelog-seen';
  const CHANGELOG_MAX_AUTO = 5;
  const CHANGELOG_MAX_MANUAL = 10;

  p.setupChangelogModal = async function () {
    const modal = document.getElementById('changelog-modal');
    if (!modal) return;
    const { open } = this.setupModal('changelog-modal');
    const body = document.getElementById('changelog-body');

    const show = (sections) => {
      body.innerHTML = sections.map(s =>
        `<section class="changelog-entry"><h3>${renderMarkdown(s.heading).replace(/^<p>|<\/p>$/g, '')}</h3>${renderMarkdown(s.body)}</section>`
      ).join('');
      body.scrollTop = 0;
      open();
    };

    let sections = [];
    try {
      const resp = await fetch('changelog.md', { cache: 'no-cache' });
      if (!resp.ok) throw new Error(`changelog fetch failed: ${resp.status}`);
      sections = parseChangelog(await resp.text());
    } catch (err) {
      console.warn('[changelog] skipped:', err);
    }

    const link = document.getElementById('help-changelog-link');
    if (link) {
      link.hidden = sections.length === 0;
      link.onclick = (e) => {
        e.preventDefault();
        document.getElementById('help-modal').classList.add('modal-hidden');
        show(sections.slice(0, CHANGELOG_MAX_MANUAL));
      };
    }
    if (sections.length === 0) return;

    let seen = null;
    try { seen = JSON.parse(safeStorage.getItem(CHANGELOG_SEEN_KEY)); } catch (e) { /* corrupt -> treat as unset */ }
    const fresh = Array.isArray(seen) ? unseenSections(sections, seen) : (this._isFirstVisit ? [] : sections);
    if (fresh.length === 0 && Array.isArray(seen)) return;

    safeStorage.setItem(CHANGELOG_SEEN_KEY, JSON.stringify(sections.map(s => s.heading)));
    if (fresh.length > 0) show(fresh.slice(0, CHANGELOG_MAX_AUTO));
  };

  // Set up reset confirmation modal.
  p.setupResetModal = function () {
    const { open } = this.setupModal('reset-modal', { onConfirm: () => this.doReset() });
    document.querySelectorAll('.ctrl-reset').forEach(btn => btn.onclick = open);
  };

  // --- Settings ---

  p.setupSettings = function () {
    const { open } = this.setupModal('settings-modal');
    document.getElementById('settings-btn').onclick = open;

    // A segmented control: the buttons (each with a data-value) inside
    // #<key>. `current` is checked now; clicking a button checks it and calls
    // onPick(value).
    const setupSegmented = (key, current, onPick) => {
      const buttons = [...document.querySelectorAll(`#${key} button`)];
      const check = (value) => {
        buttons.forEach(btn => btn.setAttribute('aria-checked', String(btn.dataset.value === value)));
      };
      check(current);
      buttons.forEach(btn => {
        btn.addEventListener('click', () => {
          check(btn.dataset.value);
          onPick(btn.dataset.value);
        });
      });
    };

    // --- Color scheme ---
    //
    // 3-way (auto / light / dark), defaulting to 'auto' (follows OS
    // prefers-color-scheme). Migrates existing users who previously toggled
    // the boolean 'setting-dark-mode' setting ('true' -> 'dark', 'false' -> 'light').
    const SCHEME_KEY = 'setting-color-scheme';
    const SCHEMES = ['auto', 'light', 'dark'];
    let colorScheme = safeStorage.getItem(SCHEME_KEY);
    if (!SCHEMES.includes(colorScheme)) {
      const legacy = safeStorage.getItem('setting-dark-mode');
      colorScheme = legacy === 'true' ? 'dark' : (legacy === 'false' ? 'light' : 'auto');
    }
    const schemeMedia = window.matchMedia?.('(prefers-color-scheme: dark)') ?? null;
    const applyColorScheme = (scheme) => {
      const dark = scheme === 'dark' || (scheme === 'auto' && Boolean(schemeMedia?.matches));
      this._applyDarkMode(dark);
    };
    applyColorScheme(colorScheme);
    setupSegmented(SCHEME_KEY, colorScheme, (value) => {
      colorScheme = value;
      safeStorage.setItem(SCHEME_KEY, colorScheme);
      applyColorScheme(colorScheme);
    });
    if (schemeMedia?.addEventListener) {
      schemeMedia.addEventListener('change', () => {
        if (colorScheme === 'auto') applyColorScheme('auto');
      });
    }

    // Each toggle: localStorage key (== its DOM id), whether to apply it
    // immediately at setup, and what "apply" means for it. Tab mode and
    // axis labels both depend on board containers that don't exist yet at
    // settings-setup time, so they skip applyOnInit and are applied during
    // puzzle load instead (see loadPuzzle / renderBoard). auto-fill-dots
    // has no apply step at all -- its value is just read from localStorage
    // on demand elsewhere.
    // Order matches the settings modal (index.html), which is sorted by
    // how often a setting gets used rather than alphabetically or by topic.
    const settingsToggles = [
      { key: 'setting-auto-fill-dots', applyOnInit: false, onChange: null },
      // Read from localStorage on demand by getHint (script.js); flipping it
      // just drops any half-finished nudge/full hint sequence.
      { key: 'setting-incremental-hints', applyOnInit: false, onChange: (self) => { self._hintStep = null; } },
      { key: 'setting-tab-mode', applyOnInit: false, onChange: (self, v) => self._applyTabMode(v) },
      {
        key: 'setting-axis-labels', applyOnInit: false, onChange: (self) => {
          // Re-render boards to apply/remove labels. Every board's grid is
          // getting torn down and rebuilt below, so the cell cache has to be
          // cleared first -- same as _renderBoards does for a full puzzle
          // load -- or the old (now-detached) cells from before this toggle
          // stick around alongside the new ones, corrupting every cache
          // lookup (_getCellsByIndex/_allCells) until the next puzzle load.
          if (self.currentPuzzle && self.regions) {
            self.clearHintUI();
            self._resetCellCache();
            self.regions.forEach((regionString, idx) => {
              const boardEl = document.getElementById(`board${idx + 1}`);
              if (boardEl) {
                boardEl.innerHTML = '';
                self.renderBoard(`board${idx + 1}`, regionString);
              }
            });
            self.updateVisuals();
            self.validate({ suppressWinToast: true });
          }
        }
      },
      { key: 'setting-show-timer', applyOnInit: true, onChange: (self, v) => self._applyShowTimer(v) },
      {
        key: 'setting-sound-effects',
        defaultValue: true,
        applyOnInit: true,
        onChange: (_self, v, fromUser) => {
          sound.setEnabled(v);
          if (fromUser && v) sound.dot();
        },
      },
      // No apply step, same as auto-fill-dots above -- _setHoverSync reads
      // this straight off localStorage on every hover, so there's nothing
      // to (re-)apply when the toggle itself changes.
      { key: 'setting-row-col-highlight', applyOnInit: false, onChange: null },
      // Opt-in cell coloring. applyOnInit: the palette bar already exists
      // (index.html); _renderHighlights no-ops until boards are rendered.
      { key: 'setting-highlights', applyOnInit: true, onChange: (self, v) => self._applyHighlightsSetting(v) },
      // applyOnInit: false -- the at-load register/unregister decision is
      // already made by index.html's inline bootstrap script, which runs
      // before this module even loads (see its own comment for why).
      // onChange only needs to handle the LIVE case: the player flipping
      // this switch mid-session.
      { key: 'setting-aggressive-caching', applyOnInit: false, onChange: (self, v) => self._applyAggressiveCaching(v) },
    ];

    for (const { key, defaultValue = false, applyOnInit, onChange } of settingsToggles) {
      const toggle = document.getElementById(key);
      const raw = safeStorage.getItem(key);
      const saved = raw === null ? defaultValue : raw === 'true';
      toggle.checked = saved;
      if (applyOnInit && onChange) onChange(this, saved, false);

      toggle.addEventListener('change', () => {
        safeStorage.setItem(key, toggle.checked);
        if (onChange) onChange(this, toggle.checked, true);
      });
    }

    // --- Button placement ---
    //
    // 3-way (top / both / floating), so like Board size it's a segmented
    // control wired outside the boolean loop above. It replaces the old
    // boolean "setting-buttons-on-bottom": anyone who'd turned that on is
    // migrated to "both" the first time they load this version.
    const PLACEMENT_KEY = 'setting-controls-placement';
    const PLACEMENTS = ['top', 'both', 'floating'];
    let placement = safeStorage.getItem(PLACEMENT_KEY);
    if (!PLACEMENTS.includes(placement)) {
      placement = safeStorage.getItem('setting-buttons-on-bottom') === 'true' ? 'both' : 'top';
      safeStorage.setItem(PLACEMENT_KEY, placement);
    }
    this._applyControlsPlacement(placement);
    setupSegmented(PLACEMENT_KEY, placement, (value) => {
      safeStorage.setItem(PLACEMENT_KEY, value);
      this._applyControlsPlacement(value);
    });

    // --- Board size ---
    //
    // A 2-way choice (Compact/Large), not a boolean, so it's wired
    // separately from settingsToggles above instead of shoehorned into
    // that boolean-only loop. See _recomputeBoardLayout/
    // _updateCellSizeSettingVisibility (renderer.js) for what the value
    // actually does and why the row is hidden below desktop width.
    const CELL_SIZE_KEY = 'setting-cell-size';
    setupSegmented(
      CELL_SIZE_KEY,
      safeStorage.getItem(CELL_SIZE_KEY) === 'compact' ? 'compact' : 'large',
      (value) => {
        safeStorage.setItem(CELL_SIZE_KEY, value);
        this._recomputeBoardLayout();
      }
    );
    this._updateCellSizeSettingVisibility();
    // After the toggles above, so the caching toggle's own handler runs first.
    setupOfflineDownload();

    // --- Clear Saves ---
    const clearSavesBtn = document.getElementById('clear-saves-btn');
    let clearSavesConfirmPending = false;
    let clearSavesConfirmTimer = null;

    clearSavesBtn.addEventListener('click', () => {
      if (!clearSavesConfirmPending) {
        // Enter confirmation state on first click.
        clearSavesConfirmPending = true;
        clearSavesBtn.textContent = 'Are you sure?';
        clearSavesBtn.classList.add('danger-btn--confirm');
        // Auto-revert confirmation after 4 seconds.
        clearSavesConfirmTimer = setTimeout(() => {
          clearSavesConfirmPending = false;
          clearSavesBtn.textContent = 'Clear saves';
          clearSavesBtn.classList.remove('danger-btn--confirm');
        }, 4000);
      } else {
        // Execute clear operation on second click.
        clearTimeout(clearSavesConfirmTimer);
        clearSavesConfirmPending = false;
        clearSavesBtn.textContent = 'Clear saves';
        clearSavesBtn.classList.remove('danger-btn--confirm');
        this._clearAllSaveData();
      }
    });
  };

  // Registers/unregisters the offline service worker live, for when the
  // player flips "Aggressive caching" mid-session rather than at page
  // load (that initial decision belongs to index.html's inline bootstrap
  // script, which runs before this module even loads -- see its own
  // comment). The OFF branch mirrors that script's teardown exactly, so
  // switching off mid-session leaves things in the same state as loading
  // the page with it already off: skipping re-registration alone isn't
  // enough, since an already-active worker keeps intercepting fetches
  // until it's actually unregistered.
  p._applyAggressiveCaching = function (enabled) {
    if (!('serviceWorker' in navigator)) return;

    if (enabled) {
      navigator.serviceWorker.register('sw.js')
        .then(() => this.showToast('Aggressive caching on — the app, and books you open, will be saved for offline play.', 'info', 3500))
        .catch((err) => {
          console.warn('Service worker registration failed:', err);
          this.showToast('Could not enable aggressive caching.', 'error', 3000);
        });
    } else {
      // Only this app's own worker -- see the same teardown in index.html.
      const ownScope = new URL('./', location.href).href;
      navigator.serviceWorker.getRegistrations().then((regs) => {
        regs.filter((reg) => reg.scope === ownScope).forEach((reg) => reg.unregister());
      });
      if ('caches' in window) {
        caches.keys().then((keys) => {
          keys.filter((k) => k.startsWith('msb-')).forEach((k) => caches.delete(k));
        });
      }
      this.showToast('Aggressive caching off.', 'info', 2000);
    }
  };

  // --- Global Event Listeners ---

  // Attach global key and click event listeners.
  p.setupGlobalListeners = function () {
    // The >=900px board grid is sized in JS against the actual measured
    // viewport (see _recomputeBoardLayout, renderer.js), so unlike the
    // pure-CSS stacked layouts below that breakpoint, it needs an explicit
    // recompute whenever the window resizes or a phone rotates. Throttled
    // to once per animation frame rather than debounced to "150ms after
    // resize events stop" -- the latter made a live drag look frozen,
    // then jump to its final size all at once the moment the user paused
    // or let go, instead of tracking the drag smoothly.
    let rafScheduled = false;
    window.addEventListener('resize', () => {
      if (rafScheduled) return;
      rafScheduled = true;
      requestAnimationFrame(() => {
        rafScheduled = false;
        this._recomputeBoardLayout();
        this._updateCellSizeSettingVisibility();
      });
    });

    // Configurable shortcuts (keybindings.js). Capture phase so it sees keys
    // before the modals' own Escape handlers -- see _handleKeydown.
    window.addEventListener('keydown', (e) => this._handleKeydown(e), true);

    window.addEventListener('pointerup', (e) => {
      // Another finger lifting mid-drag is none of this drag's business.
      if (this.isDragging && e.pointerId !== this.activePointerId) return;
      if (this.isDragging) {
        this._commitDrag();
        this.isDragging = false;
      }
      this.clearDragHighlights();
      this.draggedIndices = [];

      // Keep hints visible when switching board tabs.
      if (e.target.closest('.board-tab')) return;
      // Pressing Hint with a hint showing cycles to the next one; clearing
      // here (pointerup fires before the click handler) would make it
      // look like the hint had been dismissed. getHint() clears it itself.
      if (e.target.closest('.ctrl-hint')) return;
      // Keep the hint visible when opening its Guide link in a new tab.
      if (e.target.closest('.toast-guide-link')) return;

      this.clearHintUI();
      const isWinToast = document.getElementById('toast').classList.contains('toast-win');
      if (!isWinToast && (!this.toastBirthTime || Date.now() - this.toastBirthTime > 500)) {
        this.hideToast();
      }
    });

    // Abort any in-progress drag when the pointer is cancelled by the browser
    // (e.g. an incoming call or system gesture interrupts the touch stream).
    window.addEventListener('pointercancel', (e) => {
      if (e.pointerId === this.activePointerId) this._abortDrag();
    });

    // Abort any in-progress drag when the user app-switches away. The page
    // becomes hidden before the pointer stream ends, so pointerup never fires.
    // Also pause the solve timer here — backgrounding the tab shouldn't count
    // as active solve time — and persist the elapsed progress, since this is
    // a common way a session ends without ever switching puzzles. When the
    // tab regains focus, resume the timer from where it left off.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        this._abortDrag();
        this._pauseTimerForBackground();
      } else if (document.visibilityState === 'visible') {
        this._resumeTimerFromBackground();
      }
    });

    // Fallback for closing/navigating away from the tab entirely — more
    // reliable than visibilitychange on some mobile browsers.
    window.addEventListener('pagehide', () => this._persistTimerProgress());

    // Allow book links inside modal text to switch categories.
    document.addEventListener('click', (e) => {
      const link = e.target.closest('.book-link');
      if (!link) return;
      const bookId = link.dataset.book;
      if (!bookId) return;
      document.getElementById('help-modal').classList.add('modal-hidden');
      this.selectCategory(bookId);
    });
  };

  // --- Navigation & Menu Setup ---

  // Silently discard an in-progress drag without committing any cell changes.
  // Called when the pointer stream is interrupted (app-switch, incoming call,
  // system gesture) so that stale drag highlights don't persist on return.
  p._abortDrag = function () {
    if (!this.isDragging && (!this.draggedIndices || this.draggedIndices.length === 0)) return;
    this.isDragging = false;
    this.draggedIndices = [];
    this.clearDragHighlights();
  };

  p.setupMenu = function () {
    const catSelect = document.getElementById('category-select');
    const puzInput = document.getElementById('puzzle-input');
    const prevBtn = document.getElementById('prev-puz');
    const nextBtn = document.getElementById('next-puz');

    // Populate categories select dropdown with optional grouping.
    const groups = new Map(); // group label -> <optgroup>
    this.categories.forEach(cat => {
      const opt = document.createElement('option');
      opt.value = cat.id;
      opt.textContent = cat.label;
      if (!cat.group) {
        catSelect.appendChild(opt);
      } else {
        if (!groups.has(cat.group)) {
          const og = document.createElement('optgroup');
          og.label = cat.group;
          catSelect.appendChild(og);
          groups.set(cat.group, og);
        }
        groups.get(cat.group).appendChild(opt);
      }
    });

    const findOption = (value) => findCategoryOption(catSelect, value);
    let loadingDepth = 0;
    const withLoading = async (fn) => {
      loadingDepth++;
      this.setLoading(true);
      try {
        await fn();
      } finally {
        loadingDepth = Math.max(0, loadingDepth - 1);
        if (loadingDepth === 0) this.setLoading(false);
      }
    };

    catSelect.onchange = async (e) => {
      const catId = e.target.value;
      if (!catId) return;
      await withLoading(async () => {
        try {
          await this.loadCategory(catId, e.detail?.targetPuz ?? 1);
          // Shown after the load so it isn't replaced by the load's own toast.
          if (e.detail?.notice) this.showToast(e.detail.notice, 'error', 4000);
        } catch (err) {
          // Restore the select & book-picker header so Prev/Next/Browse keep
          // operating on the book that's actually still on screen.
          if (this.currentCategoryId) {
            const prevOpt = findOption(this.currentCategoryId);
            if (prevOpt) {
              catSelect.value = this.currentCategoryId;
              const nameEl = document.getElementById('bpb-current-name');
              if (nameEl) nameEl.textContent = prevOpt.textContent;
            }
          }
          this.showToast("Could not load category", "error");
          console.error(err);
        }
      });
    };

    this.commitPuzzleSelection = async () => {
      let val = parseInt(puzInput.value, 10);
      // Stay in custom CSV category if active.
      const catId = (this.currentCategoryId && !findOption(this.currentCategoryId))
        ? this.currentCategoryId
        : catSelect.value;
      if (isNaN(val)) val = 1;

      // Skip if puzzle is already active. currentPuzzleNum (not
      // currentPuzzle.id) -- see stepPuzzle's comment for why the two
      // differ for the "daily" category.
      if (this.currentCategoryId === catId && this.currentPuzzleNum === val) return;

      await withLoading(async () => {
        try {
          await this.loadCategory(catId, val);
        } catch (err) {
          puzInput.value = this.currentPuzzleNum || 1;
          this.showToast("Could not load puzzle", "error");
          console.error(err);
        }
      });
    };

    this.stepPuzzle = (delta) => {
      // Steps from the puzzle actually on screen (currentPuzzleNum, set
      // by loadCategory/loadDailyCategory once a load completes) rather
      // than puzInput.value, which can hold an uncommitted draft the
      // user typed but never pressed Enter on. Reading the box directly
      // used to mean typing "50" (without committing) and clicking →
      // jumped straight to 51 -- silently skipping the puzzle you typed
      // and never showing it at all. currentPuzzle?.id isn't a safe
      // substitute either: for the "daily" category it's the puzzle's
      // position in a much larger source file, not its 1-4 daily slot.
      let val = this.currentPuzzleNum || 1;
      const total = parseInt(puzInput.max) || 0;

      if (delta < 0 && val <= 1) {
        this.showToast("You're on the first puzzle in this book.", "info");
        return;
      }
      if (delta > 0 && total > 0 && val >= total) {
        this.showToast("You're on the last puzzle in this book.", "info");
        return;
      }

      puzInput.value = val + delta;
      this.commitPuzzleSelection();
    };

    // Act on `click`, which keyboards and screen readers produce too. The
    // pointerdown default is still prevented so that tapping an arrow doesn't
    // take focus from the puzzle number box.
    for (const [btn, delta] of [[prevBtn, -1], [nextBtn, 1]]) {
      btn.onpointerdown = (e) => e.preventDefault();
      btn.onclick = () => this.stepPuzzle(delta);
    }

    // iOS's number pad has no Enter key, so a typed number needs another
    // way to be committed: while there's an uncommitted draft, a "Go"
    // button takes the place of the "of N" label under the box.
    const goBtn = document.getElementById('puzzle-go-btn');
    const countLabel = document.getElementById('puzzle-count-label');
    const syncGoButton = () => {
      const draft = parseInt(puzInput.value, 10);
      const pending = document.activeElement === puzInput && !isNaN(draft) && draft !== this.currentPuzzleNum;
      goBtn.hidden = !pending;
      countLabel.hidden = pending;
    };
    const commitAndClose = () => {
      this.commitPuzzleSelection();
      puzInput.blur();
    };

    puzInput.addEventListener('input', (e) => {
      // Commit spinner inputs immediately; wait for explicit actions when typing.
      if (e.inputType === undefined || e.inputType === 'insertReplacementText') {
        this.commitPuzzleSelection();
      }
      syncGoButton();
    });

    puzInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitAndClose();
      }
    });

    // pointerdown (not click), with the default prevented so the box keeps
    // focus: the blur handler below would otherwise discard the draft
    // before a click could land. Keyboard activation still arrives as a
    // click (detail 0).
    goBtn.onpointerdown = (e) => { e.preventDefault(); commitAndClose(); };
    goBtn.onclick = (e) => { if (e.detail === 0) commitAndClose(); };

    // Clicking away from an uncommitted edit discards it rather than
    // acting like a silent Enter -- typing a number and then clicking
    // the board (or anything else) shouldn't navigate you away without
    // asking. Only Enter (above) and the native spinner arrows (via the
    // 'input' handler above) actually commit.
    puzInput.addEventListener('blur', () => {
      puzInput.value = this.currentPuzzleNum || 1;
      syncGoButton();
    });
  };

  // --- Browse Modal ---

  p.setupBrowseModal = function () {
    const { open, close } = this.setupModal('browse-modal');
    this._closeBrowseModal = close;

    document.getElementById('browse-btn').onclick = () => {
      this._renderBrowseGrid();
      open();
    };

    // One handler for every tile (a book can have a thousand or more).
    document.getElementById('browse-grid').addEventListener('click', (e) => {
      const tile = e.target.closest('.browse-tile');
      if (!tile) return;
      close();
      document.getElementById('puzzle-input').value = tile.dataset.num;
      this.commitPuzzleSelection();
    });

    document.getElementById('browse-jump-btn').onclick = async () => {
      await this._ensureBrowseIds();
      const firstUnsolved = this._findFirstUnsolvedPuzzleNum();
      if (firstUnsolved === null) {
        this.showToast("You've solved every puzzle in this book! 🎉", "success");
        return;
      }
      close();
      const puzInput = document.getElementById('puzzle-input');
      puzInput.value = firstUnsolved;
      this.commitPuzzleSelection();
    };
  };

  p._ensureBrowseIds = async function (puzzles = this.loadedPuzzles) {
    if (!puzzles?.length) return;
    await Promise.all(puzzles.map(async (puz) => {
      if (!puz._cachedId) {
        puz._cachedId = await this.computePuzzleId(puz);
      }
    }));
  };

  // Render list of puzzles in the browse modal grid.
  p._renderBrowseGrid = async function () {
    const { storageManager } = this._deps;
    const grid = document.getElementById('browse-grid');
    const jumpsEl = document.getElementById('browse-jumps');
    const renderToken = (this._browseRenderToken = (this._browseRenderToken || 0) + 1);
    grid.innerHTML = '';
    if (jumpsEl) {
      jumpsEl.textContent = '';
      jumpsEl.hidden = true;
    }

    const puzzles = this.loadedPuzzles;
    if (!puzzles?.length) return;

    // Cache puzzle IDs.
    await this._ensureBrowseIds(puzzles);
    if (this._browseRenderToken !== renderToken || this.loadedPuzzles !== puzzles) return;

    // Identify solved puzzles.
    const solvedIds = new Set(storageManager.getSolvedList());
    const currentId = this.currentPuzzleUniqueId;
    grid.innerHTML = '';

    const solvedCount = puzzles.filter(puz => solvedIds.has(puz._cachedId)).length;
    const total = puzzles.length;
    const pct = Math.round(solvedCount / total * 100);
    const toolbarEl = document.querySelector('#browse-modal .browse-toolbar');
    if (toolbarEl) {
      const existing = toolbarEl.querySelector('.browse-completion');
      const completionEl = existing ?? document.createElement('div');
      completionEl.className = 'browse-completion';
      completionEl.textContent = `${solvedCount} of ${total} puzzles solved (${pct}%)`;
      if (!existing) toolbarEl.appendChild(completionEl);

      const existingShare = toolbarEl.querySelector('.browse-share-btn');
      const canShareDaily = this.currentCategoryId === 'daily' && solvedCount === total;
      if (canShareDaily) {
        const shareBtn = existingShare ?? document.createElement('button');
        shareBtn.type = 'button';
        shareBtn.className = 'browse-jump-btn browse-share-btn';
        shareBtn.textContent = 'Share daily results';
        shareBtn.onclick = () => this._shareDailyResults();
        if (!existingShare) toolbarEl.appendChild(shareBtn);
      } else if (existingShare) {
        existingShare.remove();
      }
    }

    let currentTier = null;
    const sectionByIdx = new Map();
    const tileNodes = [];
    const frag = document.createDocumentFragment();
    puzzles.forEach((puz, i) => {
      const num = i + 1;

      // Insert a full-width tier header whenever the tier changes.
      if (puz.tier && puz.tier !== currentTier) {
        currentTier = puz.tier;
        const header = document.createElement('div');
        header.className = 'browse-tier-header';
        header.textContent = puz.tier;
        frag.appendChild(header);
        sectionByIdx.set(i, header);
      }

      const isSolved = solvedIds.has(puz._cachedId);
      const isInProgress = !isSolved && this._puzzleHasProgress(puz._cachedId);

      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'browse-tile';
      tile.textContent = num;
      tile.dataset.num = num;
      tile.setAttribute('aria-label',
        `Puzzle ${num}${isSolved ? ' (solved)' : isInProgress ? ' (in progress)' : ''}`);

      if (isSolved) tile.classList.add('bt-solved');
      else if (isInProgress) tile.classList.add('bt-in-progress');
      if (puz._cachedId === currentId) tile.classList.add('bt-current');

      frag.appendChild(tile);
      tileNodes.push(tile);
    });
    grid.appendChild(frag);

    if (jumpsEl) {
      const jumps = computeBrowseJumps(puzzles);
      jumpsEl.textContent = '';
      jumpsEl.hidden = jumps.length < 2;
      for (const jt of jumps) {
        const targetEl = jt.targetKind === 'section' ? sectionByIdx.get(jt.index) : tileNodes[jt.index];
        if (!targetEl) continue;
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'browse-jump-pill';
        pill.textContent = jt.label;
        pill.addEventListener('click', () => targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' }));
        jumpsEl.appendChild(pill);
      }
    }

    // Scroll active puzzle tile into view once laid out.
    const scrollCurrent = () => {
      const currentTile = grid.querySelector('.bt-current');
      if (currentTile) currentTile.scrollIntoView({ block: 'nearest' });
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scrollCurrent);
    else scrollCurrent();
  };

  // Whether a (not-yet-solved) puzzle has any player-made marks saved for
  // it -- i.e. it should show as "in progress" (yellow) rather than
  // untouched (gray) in the browse grid. A save record always exists once
  // a puzzle has been visited at all (see history.js's saveCurrentState),
  // including right after doReset() clears it back to every cell CELL.NONE
  // -- so "in progress" specifically means the saved state contains at
  // least one star or dot, not just "a save record exists". This is what
  // makes a reset puzzle fall back to gray instead of staying yellow.
  p._puzzleHasProgress = function (puzzleId) {
    const { storageManager } = this._deps;
    const savedState = storageManager.getPuzzleState(puzzleId);
    return !!savedState && savedState.some(cell => cell !== CELL.NONE);
  };

  // Find the first unsolved puzzle index in the active book.
  p._findFirstUnsolvedPuzzleNum = function () {
    const { storageManager } = this._deps;
    const solvedIds = new Set(storageManager.getSolvedList());
    const idx = this.loadedPuzzles.findIndex(puz => !solvedIds.has(puz._cachedId));
    return idx === -1 ? null : idx + 1;
  };

  // --- Book Picker ---

  // Select a category and load its first puzzle.
  p.selectCategory = function (catId) {
    const catSelect = document.getElementById('category-select');
    const currentNameEl = document.getElementById('bpb-current-name');
    catSelect.value = catId;
    const targetPuz = this._getRememberedPuzzleNum(catId);
    catSelect.dispatchEvent(new CustomEvent('change', { detail: { targetPuz } }));
    const opt = findCategoryOption(catSelect, catId);
    if (opt) currentNameEl.textContent = opt.textContent;
  };

  // Set up the book picker modal with grouped categories.
  p.setupBookPicker = function () {
    const catSelect = document.getElementById('category-select');
    const body = document.getElementById('bp-modal-body');
    const openBtn = document.getElementById('book-picker-btn');
    const currentNameEl = document.getElementById('bpb-current-name');

    // Metadata is loaded from the manifest.
    const groupMeta = (g) => this.groups[g] ?? { icon: '📖', blurb: '', desc: '' };
    const catObj = (id) => this.categories.find(c => c.id === id);
    const catDesc = (id) => catObj(id)?.desc ?? '';
    const catStars = (id) => catObj(id)?.stars ?? 1;
    const catSize = (id) => catObj(id)?.size ?? null;

    const getStructuredCategories = () => {
      const groups = [];
      for (const child of catSelect.children) {
        if (child.tagName === 'OPTGROUP') {
          groups.push({
            group: child.label,
            cats: [...child.children].map(o => ({ id: o.value, label: o.textContent })),
          });
        } else if (child.tagName === 'OPTION') {
          let ug = groups.find(g => g.group === '__ungrouped__');
          if (!ug) { ug = { group: '__ungrouped__', cats: [] }; groups.push(ug); }
          ug.cats.push({ id: child.value, label: child.textContent });
        }
      }
      return groups;
    };

    const { open: rawOpenModal, close: closeModal } = this.setupModal('book-picker-modal');
    const openModal = () => { rawOpenModal(); renderGroups(); };
    openBtn.onclick = openModal;

    const makeEl = (tag, className, text) => {
      const el = document.createElement(tag);
      el.className = className;
      el.textContent = text;
      return el;
    };
    const makeSpan = (className, text) => makeEl('span', className, text);

    const makeGroupCard = (name, icon, sub, desc, active, starsBadgeText) => {
      const card = document.createElement('button');
      card.className = 'bp-group-card' + (active ? ' bp-active' : '');
      if (starsBadgeText) card.appendChild(makeSpan('bp-card-stars-badge', starsBadgeText));
      card.appendChild(makeSpan('bp-icon', icon));
      card.appendChild(makeSpan('bp-group-name', name));
      if (sub) card.appendChild(makeSpan('bp-group-sub', sub));
      if (desc) card.appendChild(makeSpan('bp-group-desc', desc));
      return card;
    };

    const renderGroups = () => {
      const groups = getStructuredCategories();
      const activeCatId = catSelect.value;
      body.innerHTML = '';
      const grid = document.createElement('div');
      grid.className = 'bp-groups';

      groups.forEach(g => {
        const meta = groupMeta(g.group);
        const isActive = g.cats.some(c => c.id === activeCatId);

        if (g.group === '__ungrouped__') {
          g.cats.forEach(cat => {
            if (cat.id === 'tmp') return;
            const numStars = catStars(cat.id);
            const card = makeGroupCard(cat.label, meta.icon, '', catDesc(cat.id), cat.id === activeCatId, '★'.repeat(numStars));
            card.onclick = () => selectCategory(cat.id);
            grid.appendChild(card);
          });
          return;
        }

        if (g.cats.length === 1) {
          const numStars = catStars(g.cats[0].id);
          const card = makeGroupCard(g.group, meta.icon, meta.blurb, catDesc(g.cats[0].id), isActive, '★'.repeat(numStars));
          card.onclick = () => selectCategory(g.cats[0].id);
          grid.appendChild(card);
          return;
        }

        // Collect all distinct star counts in this group
        const starCounts = [...new Set(g.cats.map(c => catStars(c.id)))].sort((a, b) => a - b);
        const badgeText = starCounts.map(s => '★'.repeat(s)).join(' / ');

        const card = makeGroupCard(g.group, meta.icon, meta.blurb, '', isActive, badgeText);
        card.onclick = () => renderDrill(g);
        grid.appendChild(card);
      });

      body.appendChild(grid);
    };

    // The top of a drill-down screen: a back button, the title, and (if there
    // is one) a description paragraph.
    const appendDrillHeader = (backLabel, onBack, titleText, descText) => {
      const back = document.createElement('button');
      back.className = 'bp-back-btn';
      back.textContent = backLabel;
      back.onclick = onBack;
      body.appendChild(back);
      body.appendChild(makeEl('div', 'bp-drill-title', titleText));
      if (descText) body.appendChild(makeEl('p', 'bp-group-desc-header', descText));
    };

    // Renders the flat list of book buttons for `cats` -- either an entire
    // group, or one size-bucket within a group -- with a back button
    // labelled `backLabel` that invokes `onBack`. Shared by renderDrill
    // (groups with one size, or none at all) and renderSizePicker's
    // per-size drill-down, so both land on identical-looking book lists.
    const renderCatList = (cats, headerTitle, headerDesc, backLabel, onBack) => {
      const activeCatId = catSelect.value;
      body.innerHTML = '';

      const list = document.createElement('div');
      list.className = 'bp-diff-list';

      cats.forEach(cat => {
        const btn = document.createElement('button');
        const isSelected = cat.id === activeCatId;
        const desc = catDesc(cat.id);
        const stars = catStars(cat.id);
        btn.className = 'bp-diff-btn' + (isSelected ? ' bp-selected' : '');
        const labelSpan = document.createElement('span');
        labelSpan.className = 'bp-diff-label';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'bp-diff-name';
        nameSpan.append(document.createTextNode(`${cat.label} `), makeSpan('bp-diff-stars-badge', '★'.repeat(stars)));
        labelSpan.appendChild(nameSpan);
        if (desc) labelSpan.appendChild(makeSpan('bp-diff-desc', desc));
        btn.append(labelSpan, makeSpan('bp-diff-arrow', isSelected ? '✓' : '›'));
        btn.onclick = () => selectCategory(cat.id);
        list.appendChild(btn);
      });

      appendDrillHeader(backLabel, onBack, headerTitle, headerDesc);
      body.appendChild(list);
    };

    // A group whose categories span more than one board size (e.g. One
    // Star's 18 books across 8x8/6x6/12x12) gets an extra "choose a size"
    // screen here before the book list, so it doesn't dump everything into
    // one long flat list. Categories with no `size` set at all (or a group
    // where every category shares the same size) fall straight through to
    // the plain flat list -- unchanged from before this existed.
    const renderSizePicker = (group, sizes, hasOther) => {
      const activeCatId = catSelect.value;
      const meta = groupMeta(group.group);
      body.innerHTML = '';

      const grid = document.createElement('div');
      grid.className = 'bp-groups';

      const catsForSize = (size) => size
        ? group.cats.filter(c => catSize(c.id) === size)
        : group.cats.filter(c => !catSize(c.id));

      const addSizeCard = (size, label) => {
        const cats = catsForSize(size);
        const isActive = cats.some(c => c.id === activeCatId);
        const count = `${cats.length} book${cats.length === 1 ? '' : 's'}`;
        // A group's manifest entry may give each size/sub-category its own icon and a one-line subtitle:
        // "sizes": {"Venn": {"icon": "🔵", "blurb": "Regions cut by overlapping rectangles"}}.
        const info = meta.sizes?.[label];
        const card = info?.blurb
          ? makeGroupCard(label, info.icon ?? meta.icon, info.blurb, count, isActive, '')
          : makeGroupCard(label, info?.icon ?? meta.icon, count, '', isActive, '');
        card.onclick = () => renderCatList(
          cats, `${group.group} · ${label}`, '', `← ${group.group}`,
          () => renderSizePicker(group, sizes, hasOther)
        );
        grid.appendChild(card);
      };

      sizes.forEach(size => addSizeCard(size, size));
      if (hasOther) addSizeCard(null, 'Other');

      appendDrillHeader('← All books', renderGroups, group.group, meta.desc);
      body.appendChild(grid);
    };

    const renderDrill = (group) => {
      const meta = groupMeta(group.group);
      // Numeric sizes ("8x8", "13x13") sort numerically; any other labels keep manifest order.
      const sizes = [...new Set(group.cats.map(c => catSize(c.id)).filter(Boolean))];
      if (sizes.every(s => !isNaN(parseInt(s, 10)))) sizes.sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
      const hasOther = sizes.length > 0 && group.cats.some(c => !catSize(c.id));

      if (sizes.length < 2) {
        renderCatList(group.cats, group.group, meta.desc, '← All books', renderGroups);
        return;
      }

      renderSizePicker(group, sizes, hasOther);
    };

    const selectCategory = (catId) => { closeModal(); this.selectCategory(catId); };

    const findOption = (value) => findCategoryOption(catSelect, value);

    // Update button label on select changes.
    catSelect.addEventListener('change', () => {
      const opt = findOption(catSelect.value);
      if (opt) currentNameEl.textContent = opt.textContent;
    });

    // Synchronize disabled state with underlying select.
    new MutationObserver(() => {
      openBtn.disabled = catSelect.disabled;
    }).observe(catSelect, { attributes: true, attributeFilter: ['disabled'] });

    // Update button label when options are ready.
    const observer = new MutationObserver(() => {
      if (catSelect.options.length > 0) {
        observer.disconnect();
        const opt = findOption(catSelect.value);
        if (opt) currentNameEl.textContent = opt.textContent;
      }
    });
    observer.observe(catSelect, { childList: true, subtree: true });
  };
}
