// Mixin for rendering logic (game state to DOM updates).

import { safeStorage } from './safe-storage.js';
import { CELL, HINT_COLOR, HINT_SOURCE_VARIANTS, HIGHLIGHT_COLORS, HIGHLIGHT_TEXTURES, markColor, markTexture } from './constants.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// An SVG element with the given attributes (values are stringified).
function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
  return el;
}

// Class names for a cell's color / texture mark, indexed like HIGHLIGHT_COLORS
// / HIGHLIGHT_TEXTURES (built once; _renderHighlights runs on every move).
const COLOR_CLASSES = HIGHLIGHT_COLORS.map(name => `cell-hl-${name}`);
const TEXTURE_CLASSES = HIGHLIGHT_TEXTURES.map(name => `cell-tx-${name}`);
const MARK_CLASSES = [...COLOR_CLASSES, ...TEXTURE_CLASSES];

export function applyRenderer(GameClass) {
  const p = GameClass.prototype;

  // Shared with _updateCellSizeSettingVisibility below (and duplicated,
  // deliberately, as a plain number in style.css's own min-width:900px
  // rule and input.js's resize-listener comment -- same tradeoff as
  // MAX_CELL below: one crisp source per file beats a cross-file import
  // for a value this small and this rarely touched).
  const DESKTOP_BREAKPOINT = 900;
  // A media query ignores pinch zoom, as the stylesheet does;
  // window.innerWidth doesn't on every browser.
  const isDesktopWidth = () => window.matchMedia(`(min-width: ${DESKTOP_BREAKPOINT}px)`).matches;

  // "Board size" setting (index.html's #setting-cell-size segmented
  // control) -- a 2-way choice between "Large" (this app's original,
  // unconfigurable behavior: cells grow up to 90px, with no allowance for
  // a hint toast) and "Compact" (same 90px cap, but _recomputeBoardLayout
  // also reserves extra room at the bottom -- see COMPACT_TOAST_RESERVE
  // below -- so a hint toast never overlaps the board).
  //
  // Originally a 3-way Small/Medium/Large cap-only choice, but a smaller
  // CAP only ever helps a short (few-row) puzzle, where the cap is
  // actually what's limiting cell size -- for anything from ~11 rows up
  // at a normal window height, the height-fit calculation already comes
  // in below every one of those caps, so all three produced an identical
  // board and an identical toast overlap. The real fix is reserving
  // toast-sized room in the height budget, which has nothing to do with
  // the cap -- hence the redesign to two options that differ ONLY in
  // reserve, not in cap.
  const MAX_CELL = 90;
  // Sized for a TYPICAL (1-2 line) hint, not the rare longest one -- a
  // reserve that guarantees zero overlap even for the longest 3-line hint
  // text in this app measured ~159-172px, which was confirmed (real
  // hardware feedback) to shrink the board more than it's worth for how
  // rarely that longest case comes up. 140px covers every ordinary hint
  // with a few px to spare; only the handful of longest-text hints (long
  // region-line-partition/cross-board descriptions) may overlap the
  // board's bottom row by ~15-20px, which was judged an acceptable trade
  // for a visibly bigger board the rest of the time.
  const COMPACT_TOAST_RESERVE = 140;
  const isCompactCellSize = () => safeStorage.getItem('setting-cell-size') === 'compact';

  // --- Cell index cache ---
  //
  // Every cell across every board, indexed by cell index (one entry per
  // board sharing that index) and as a flat list, so hot paths (drag
  // highlighting, hover sync, hint highlighting, visual refresh) can look
  // cells up directly instead of re-querying the DOM on every call. Reset
  // once per puzzle load (loadPuzzle clears both before rendering any
  // board) and populated incrementally as each board's grid is built.

  // Clears the cache; call once before (re)building any boards for a puzzle.
  p._resetCellCache = function () {
    this._cellsByIndex = new Map();
    this._allCells = [];
    // The old board's DOM (including any tile-outline/region-outline
    // overlays) is about to be replaced wholesale -- drop stale references
    // rather than leaving them pointing at detached nodes.
    this._hintTileOutlineEls = [];
    this._hintRegionOutlineEls = [];
  };

  // Registers one cell element under its index. Called once per cell as
  // _buildGrid creates it.
  p._registerCell = function (idx, cell) {
    if (!this._cellsByIndex) this._cellsByIndex = new Map();
    if (!this._allCells) this._allCells = [];
    if (!this._cellsByIndex.has(idx)) this._cellsByIndex.set(idx, []);
    this._cellsByIndex.get(idx).push(cell);
    this._allCells.push(cell);
  };

  // Every cell (across every board) sharing the given index, in board order.
  p._getCellsByIndex = function (idx) {
    return this._cellsByIndex?.get(idx) ?? [];
  };

  // Copies of cell `idx` on just the listed boards (every board if `boards` is
  // omitted); a board that doesn't exist is skipped.
  p._cellsOnBoards = function (idx, boards) {
    const all = this._getCellsByIndex(idx);
    return boards ? boards.map(b => all[b]).filter(Boolean) : all;
  };

  // --- Board Construction ---

  // Render cell grid and SVG region borders for a board.
  p.renderBoard = function (id, regionMap) {
    const wrapper = document.getElementById(id);
    const grid = this._buildGrid(this.voidCells ?? new Set());
    const svg = this._buildRegionSvg(regionMap);

    const axisLabelsOn = safeStorage.getItem('setting-axis-labels') === 'true';
    if (axisLabelsOn) {
      wrapper.classList.add('grid-wrapper--labeled');

      // Define grid template using custom property fallback directly.
      wrapper.style.gridTemplateColumns = `var(--cell-size) repeat(${this.n}, var(--cell-size))`;
      wrapper.style.gridTemplateRows = `var(--cell-size) repeat(${this.n}, var(--cell-size))`;

      // Corner spacer.
      const corner = document.createElement('div');
      corner.className = 'axis-corner';
      corner.style.gridRow = '1';
      corner.style.gridColumn = '1';
      wrapper.appendChild(corner);

      // Column labels (A-Z).
      for (let c = 0; c < this.n; c++) {
        const label = document.createElement('div');
        label.className = 'axis-label axis-label--col';
        label.textContent = String.fromCharCode(65 + c);
        label.setAttribute('aria-hidden', 'true');
        label.style.gridRow = '1';
        label.style.gridColumn = String(c + 2);
        wrapper.appendChild(label);
      }

      // Row labels (1-N).
      for (let r = 0; r < this.n; r++) {
        const label = document.createElement('div');
        label.className = 'axis-label axis-label--row';
        label.textContent = String(r + 1);
        label.setAttribute('aria-hidden', 'true');
        label.style.gridRow = String(r + 2);
        label.style.gridColumn = '1';
        wrapper.appendChild(label);
      }

      // Inner wrapper to hold grid and SVG overlay.
      const inner = document.createElement('div');
      inner.className = 'axis-board-inner';
      inner.style.gridRow = `2 / span ${this.n}`;
      inner.style.gridColumn = '2';
      // Set dimensions explicitly so absolute overlay matches board dimensions.
      inner.style.width = `calc(${this.n} * var(--cell-size))`;
      inner.style.height = `calc(${this.n} * var(--cell-size))`;
      inner.appendChild(grid);
      inner.appendChild(svg);
      wrapper.appendChild(inner);
    } else {
      wrapper.classList.remove('grid-wrapper--labeled');
      wrapper.style.gridTemplateColumns = '';
      wrapper.style.gridTemplateRows = '';
      wrapper.appendChild(grid);
      wrapper.appendChild(svg);
    }
  };

  // Build cell grid element.
  p._buildGrid = function (voidCells) {
    const grid = document.createElement('div');
    grid.className = 'star-battle-grid';
    grid.style.width = 'fit-content';
    grid.style.gridTemplateColumns = `repeat(${this.n}, var(--cell-size))`;
    grid.oncontextmenu = (e) => e.preventDefault();

    for (let i = 0; i < this.n * this.n; i++) {
      const cell = document.createElement('div');
      cell.dataset.index = i;
      this._registerCell(i, cell);
      if (voidCells.has(i)) {
        cell.className = 'cell cell--void';
        grid.appendChild(cell);
        continue;
      }
      cell.className = 'cell';
      grid.appendChild(cell);
    }

    // Synchronize hover state across boards on pointer devices (delegated on
    // grid instead of attaching per-cell closures).
    if (window.matchMedia('(pointer: fine)').matches) {
      let hoveredIdx = null;
      grid.addEventListener('pointerover', (e) => {
        if (this.isDragging) return;
        const cell = e.target.closest('.cell');
        if (!cell || cell.classList.contains('cell--void')) return;
        const idx = parseInt(cell.dataset.index, 10);
        if (idx === hoveredIdx) return;
        if (hoveredIdx !== null) this._setHoverSync(hoveredIdx, false);
        hoveredIdx = idx;
        this._setHoverSync(idx, true);
      });
      grid.addEventListener('pointerout', (e) => {
        if (hoveredIdx === null) return;
        const nextCell = e.relatedTarget?.closest?.('.cell');
        if (nextCell && grid.contains(nextCell) && parseInt(nextCell.dataset.index, 10) === hoveredIdx) return;
        this._setHoverSync(hoveredIdx, false);
        hoveredIdx = null;
      });
    }

    grid.onpointerdown = (e) => {
      if (e.button !== 0 && e.button !== 2) return;
      const cell = e.target.closest('.cell');
      if (!cell) return;
      e.preventDefault();
      const idx = parseInt(cell.dataset.index);
      if (this.voidCells?.has(idx)) return;
      // A second finger can't take over a stroke already spanning several
      // cells, which would silently throw the stroke away. (A primary pointer
      // means no other of its kind is down, so the old stroke is stale.) If
      // the two fingers turn into a pinch, the browser cancels the stroke.
      if (this.isDragging && !e.isPrimary && this.draggedIndices.length > 1) return;
      cell.setPointerCapture(e.pointerId);
      // Otherwise the newest pointer owns the drag; events from any other (a
      // finger resting on one cell) are ignored until it ends.
      this.activePointerId = e.pointerId;
      this.lastDraggedIndex = idx;
      this.handleStart(idx, e.button === 2);
    };

    grid.onpointerover = (e) => {
      const cell = e.target.closest('.cell');
      if (!cell || !this.isDragging || e.pointerId !== this.activePointerId) return;
      const idx = parseInt(cell.dataset.index);
      if (idx !== this.lastDraggedIndex) {
        this.lastDraggedIndex = idx;
        this.handleDrag(idx);
      }
    };

    grid.onpointermove = (e) => {
      if (!this.isDragging || e.pointerId !== this.activePointerId) return;
      // Fall back to elementFromPoint for touch drag support.
      const cell = document.elementFromPoint(e.clientX, e.clientY)?.closest('.cell');
      if (cell) {
        const idx = parseInt(cell.dataset.index);
        if (idx !== this.lastDraggedIndex) {
          this.lastDraggedIndex = idx;
          this.handleDrag(idx);
        }
      }
    };

    return grid;
  };

  // Build SVG overlay containing region borders.
  p._buildRegionSvg = function (regionMap) {
    const COORD = 100;
    const totalCoord = this.n * COORD;
    const STROKE = COORD * 0.07;
    const HALF = STROKE / 2;

    const svg = svgEl('svg', {
      class: 'region-svg',
      viewBox: `${-HALF} ${-HALF} ${totalCoord + STROKE} ${totalCoord + STROKE}`,
    });

    // Draw boundary paths between different regions.
    let paths = "";
    for (let i = 0; i < this.n * this.n; i++) {
      const r = Math.floor(i / this.n), c = i % this.n;
      const x2 = (c + 1) * COORD, y2 = (r + 1) * COORD;
      if (c < this.n - 1 && regionMap[i] !== regionMap[i + 1])
        paths += `M ${x2} ${r * COORD} L ${x2} ${y2} `;
      if (r < this.n - 1 && regionMap[i] !== regionMap[i + this.n])
        paths += `M ${c * COORD} ${y2} L ${x2} ${y2} `;
    }

    svg.appendChild(svgEl('rect', {
      x: 0, y: 0, width: totalCoord, height: totalCoord,
      fill: 'none', stroke: 'black', 'stroke-width': STROKE,
    }));
    svg.appendChild(svgEl('path', {
      d: paths, stroke: 'black', 'stroke-width': STROKE,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none',
    }));

    return svg;
  };

  // Prototype: colored region-boundary outlines for hints (the KrazyDad-
  // style "outline the region instead of filling its cells" treatment).
  // Reuses the same edge-tracing idea as _buildRegionSvg above (an edge
  // gets drawn wherever a cell's neighbor isn't "the same thing"), just
  // generalized from "differs in regionMap" to "isn't in this cell set" --
  // and checking all four neighbors per cell (not just right/bottom)
  // since a hint's cell set isn't the full board partition _buildRegionSvg
  // relies on to make the right/bottom-only trick exhaustive. Cheap to
  // call once per hint render (a handful of set lookups per cell), not a
  // hot path.
  //
  // `cellSets` is an array of { indices, color, inset? } -- one entry per shape to
  // outline on THIS board, each in its own color. Multiple disjoint
  // regions in one entry's indices each get their own traced boundary
  // (a cell only shares an edge with something in the SAME entry if
  // they're physically adjacent, so unrelated regions never bleed into
  // each other); two regions in one entry that DO touch merge into a
  // single outline around their union, which is the desired behavior for
  // rules that treat a touching pair as one combined unit.
  p._buildRegionOutlineSvg = function (cellSets) {
    const n = this.n;
    const COORD = 100;
    const totalCoord = n * COORD;
    // Thicker than the base black border (0.07) so a hint's outline reads
    // as a deliberate overlay, not just another grid line -- extra width
    // (vs. the earlier 0.12) makes up for the stroke now being drawn at
    // reduced opacity (see .region-outline-svg path in style.css) so the
    // black border/grid lines underneath stay visible through it.
    const STROKE = COORD * 0.16;
    // The viewBox padding, though, must match _buildRegionSvg's (0.07-based)
    // exactly, NOT this element's own (thicker) STROKE -- both svgs are
    // absolutely positioned to fill the exact same 100%-width/height
    // container, so their coordinate-to-pixel scale only matches (and a
    // board-coordinate like "cell (0,0)'s corner" only lands on the same
    // pixel in both) when their viewBoxes use the same padding. Using this
    // svg's own wider STROKE here throws that off proportionally to 1/n,
    // most visible at the board's outer edge where the two boundaries'
    // padding-driven offset is largest. Any stroke width beyond this
    // shared padding simply gets clipped at the container edge, same as
    // it would be for _buildRegionSvg's own border.
    const VIEWBOX_STROKE = COORD * 0.07;
    const VIEWBOX_HALF = VIEWBOX_STROKE / 2;

    const svg = svgEl('svg', {
      class: 'region-outline-svg',
      viewBox: `${-VIEWBOX_HALF} ${-VIEWBOX_HALF} ${totalCoord + VIEWBOX_STROKE} ${totalCoord + VIEWBOX_STROKE}`,
    });

    // An entry with `inset: true` (used for a whole row/column -- always a
    // rectangle) is drawn as a dashed rectangle around its cells'
    // bounding box, pulled INSIDE the cells by INSET, so it never sits on
    // a region edge that another outline in the same hint may also trace.
    const INSET = COORD * 0.15;
    for (const { indices, color, inset } of cellSets) {
      const set = new Set(indices);
      let paths = "";
      if (inset && set.size > 0) {
        const rows = [...set].map(i => Math.floor(i / n)), cols = [...set].map(i => i % n);
        const x1 = Math.min(...cols) * COORD + INSET, y1 = Math.min(...rows) * COORD + INSET;
        const x2 = (Math.max(...cols) + 1) * COORD - INSET, y2 = (Math.max(...rows) + 1) * COORD - INSET;
        paths = `M ${x1} ${y1} L ${x2} ${y1} L ${x2} ${y2} L ${x1} ${y2} Z`;
      } else for (const i of set) {
        const r = Math.floor(i / n), c = i % n;
        const x1 = c * COORD, y1 = r * COORD, x2 = x1 + COORD, y2 = y1 + COORD;
        if (r === 0 || !set.has(i - n)) paths += `M ${x1} ${y1} L ${x2} ${y1} `;     // top
        if (r === n - 1 || !set.has(i + n)) paths += `M ${x1} ${y2} L ${x2} ${y2} `; // bottom
        if (c === 0 || !set.has(i - 1)) paths += `M ${x1} ${y1} L ${x1} ${y2} `;     // left
        if (c === n - 1 || !set.has(i + 1)) paths += `M ${x2} ${y1} L ${x2} ${y2} `; // right
      }
      if (!paths) continue;
      svg.appendChild(svgEl('path', {
        class: `region-outline-${color}`,
        d: paths,
        'stroke-width': STROKE,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        fill: 'none',
        ...(inset && { 'stroke-dasharray': `${COORD * 0.3} ${COORD * 0.22}` }),
      }));
    }
    return svg;
  };

  // Draws one region-outline SVG per board involved -- `regionOutlines` is
  // an array of { indices, color, boardIdx }, grouped here by boardIdx
  // since each board needs its own overlay (same coordinate space as
  // _buildRegionSvg's board-sized viewBox). Appended as a LATER sibling of
  // that board's own .region-svg (found via grid.parentElement, the same
  // container _buildRegionSvg's output lives in), so the colored outline
  // paints on top of the plain black region borders rather than under or
  // beside them.
  p._applyRegionOutlines = function (regionOutlines) {
    const byBoard = new Map();
    for (const ro of regionOutlines) {
      if (!byBoard.has(ro.boardIdx)) byBoard.set(ro.boardIdx, []);
      byBoard.get(ro.boardIdx).push(ro);
    }
    for (const [boardIdx, sets] of byBoard) {
      const repIdx = sets[0].indices[0];
      const grid = this._getCellsByIndex(repIdx)[boardIdx]?.parentElement;
      if (!grid?.parentElement) continue;
      const svg = this._buildRegionOutlineSvg(sets);
      grid.parentElement.appendChild(svg);
      this._hintRegionOutlineEls.push(svg);
    }
  };

  p._clearRegionOutlines = function () {
    for (const el of this._hintRegionOutlineEls ?? []) el.remove();
    this._hintRegionOutlineEls = [];
  };

  // --- Cell & Board Visuals ---

  // Update cell contents based on state value (star/dot/empty).
  p.updateCellVisual = function (cell, val) {
    cell.innerHTML = val === CELL.STAR ? '<span class="star">★</span>'
      : val === CELL.DOT ? '<div class="dot"></div>'
        : '';
  };

  // Update visuals for all cells.
  p.updateVisuals = function () {
    this._allCells.forEach(cell => {
      this.updateCellVisual(cell, this.state[cell.dataset.index]);
    });
    this._renderHighlights();
  };

  // --- Cell marks (opt-in "Cell colors" setting) ---
  //
  // The player's own marks, kept in this.highlights (cell index -> a mark, or
  // null; constants.js's markColor/markTexture/makeMark unpack it)
  // independently of the dot/star state. A cell holds at most one color and
  // one texture. A mark is drawn as `cell-hl-<name>` (color) and
  // `cell-tx-<name>` (texture) classes, which style.css orders BELOW errors,
  // hint colors, drag and hover so those stay readable on top of one.
  // Marks are hidden entirely (not just overridden) while a hint is showing,
  // and on a cell holding a dot or star -- a mark can still be placed there;
  // it stays in memory and shows when the dot goes -- and come back when the
  // hint is dismissed. The palette's Hide/Show toggle (this._marksHidden)
  // hides them all the same way without touching them; painting a mark
  // shows them again (script.js's _setHighlights).
  p._highlightsEnabled = function () {
    return safeStorage.getItem('setting-highlights') === 'true';
  };

  p._renderHighlights = function () {
    if (!this._allCells || !this.highlights) return;
    const show = this._highlightsEnabled() && !this._hintShowing && !this._marksHidden;
    if (!show && !this._hasRenderedHighlights) return;
    let anyShown = false;
    this._allCells.forEach(cell => {
      cell.classList.remove(...MARK_CLASSES);
      const idx = cell.dataset.index;
      if (!show || this.state[idx] !== CELL.NONE) return;
      const mark = this.highlights[idx];
      const color = markColor(mark);
      const texture = markTexture(mark);
      if (color != null) { cell.classList.add(COLOR_CLASSES[color]); anyShown = true; }
      if (texture != null) { cell.classList.add(TEXTURE_CLASSES[texture]); anyShown = true; }
    });
    this._hasRenderedHighlights = anyShown;
  };

  p._renderHighlightForIndex = function (idx) {
    if (!this.highlights) return;
    const show = this._highlightsEnabled() && !this._hintShowing && !this._marksHidden;
    if (!show && !this._hasRenderedHighlights) return;
    const mark = this.highlights[idx];
    const color = show && this.state[idx] === CELL.NONE ? markColor(mark) : null;
    const texture = show && this.state[idx] === CELL.NONE ? markTexture(mark) : null;
    this._getCellsByIndex(idx).forEach(cell => {
      cell.classList.remove(...MARK_CLASSES);
      if (color != null) cell.classList.add(COLOR_CLASSES[color]);
      if (texture != null) cell.classList.add(TEXTURE_CLASSES[texture]);
    });
    if (color != null || texture != null) this._hasRenderedHighlights = true;
  };

  // Build the palette bar: a first row with the "Dots & stars" mode button,
  // one swatch per color and the "Hide marks" toggle, then a second row with one button
  // per texture. Exactly one button across both rows is pressed (one brush
  // at a time). Called once at startup; shown/hidden by the setting. The
  // bar has a twin below the boards (index.html's #highlight-palette-bottom,
  // shown with "Button placement: Top & bottom"), so every palette element
  // gets its own full set of buttons and _syncBrushUI keeps them in step.
  p.setupHighlightPalette = function () {
    this.activeHighlight = null;
    this.activeTexture = null;
    this._marksHidden = false;
    document.querySelectorAll('.highlight-palette').forEach(palette => this._buildHighlightPalette(palette));
    this._syncMarksToggle();
    this._selectHighlight(null);
  };

  p._buildHighlightPalette = function (palette) {
    const makeButton = (color, label, className) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `hl-btn ${className}`;
      btn.setAttribute('aria-label', label);
      btn.title = label;
      btn.onclick = () => this._selectHighlight(color);
      palette.appendChild(btn);
      return btn;
    };
    const none = makeButton(null, 'Place dots and stars', 'hl-btn--none');
    none.textContent = 'Dots & stars';
    HIGHLIGHT_COLORS.forEach((name, i) => {
      makeButton(i, `Color cells ${name}`, `hl-swatch hl-swatch-${name}`);
    });

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'hl-toggle-btn';
    toggle.onclick = () => this._setMarksHidden(!this._marksHidden);
    palette.appendChild(toggle);

    // Force the textures onto their own row.
    const rowBreak = document.createElement('div');
    rowBreak.className = 'hl-row-break';
    palette.appendChild(rowBreak);
    HIGHLIGHT_TEXTURES.forEach((name, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `hl-tex-btn hl-tex-${name}`;
      btn.setAttribute('aria-label', `Texture: ${name}`);
      btn.title = `Texture: ${name}`;
      btn.onclick = () => this._selectTexture(i);
      palette.appendChild(btn);
    });
  };

  // Hide or show every mark at once. Hiding only stops drawing them; they
  // stay in memory, saves and undo history untouched.
  p._setMarksHidden = function (hidden) {
    this._marksHidden = hidden;
    this._syncMarksToggle();
    this._renderHighlights();
  };

  p._syncMarksToggle = function () {
    document.querySelectorAll('.hl-toggle-btn').forEach(btn => {
      btn.textContent = this._marksHidden ? 'Show marks' : 'Hide marks';
      btn.title = this._marksHidden ? 'Show every color and texture again' : 'Hide every color and texture (they are kept)';
      btn.setAttribute('aria-pressed', String(!!this._marksHidden));
    });
  };

  // Switch between dot/star mode (null) and painting with color `color`.
  p._selectHighlight = function (color) {
    this.activeHighlight = color;
    this.activeTexture = null;
    this._syncBrushUI();
  };

  // Switch to painting with texture `tex`.
  p._selectTexture = function (tex) {
    this.activeHighlight = null;
    this.activeTexture = tex;
    this._syncBrushUI();
  };

  // Reflect the current brush in the palette buttons, the board's mode class
  // and the cursor/drag tint (style.css, "In color mode ...").
  p._syncBrushUI = function () {
    const color = this.activeHighlight;
    const tex = this.activeTexture;
    document.querySelectorAll('.highlight-palette').forEach(palette => {
      palette.querySelectorAll('.hl-btn').forEach((btn, i) => {
        // Button 0 is "Dots & stars" (no brush); swatch i+1 is color i.
        btn.setAttribute('aria-pressed', String(i === (color == null ? 0 : color + 1) && tex == null));
      });
      palette.querySelectorAll('.hl-tex-btn').forEach((btn, i) => {
        btn.setAttribute('aria-pressed', String(i === tex));
      });
    });
    document.body.classList.toggle('highlight-mode', color != null || tex != null);
    // Textures have no color of their own: tint with gray.
    if (color != null) {
      document.body.style.setProperty('--hl-active', `var(--hl-${HIGHLIGHT_COLORS[color]})`);
    } else if (tex != null) {
      document.body.style.setProperty('--hl-active', 'var(--hl-gray)');
    }
  };

  // Show/hide the palettes: the top one whenever the setting is on, the
  // bottom twin only when the bottom control bar is showing too. Reads the
  // placement off the body class that _applyControlsPlacement maintains.
  p._syncPaletteVisibility = function () {
    const on = safeStorage.getItem('setting-highlights') === 'true';
    const top = document.getElementById('highlight-palette');
    const bottom = document.getElementById('highlight-palette-bottom');
    if (top) top.hidden = !on;
    if (bottom) bottom.hidden = !(on && document.body.classList.contains('show-bottom-controls'));
  };

  p._applyHighlightsSetting = function (on) {
    this._syncPaletteVisibility();
    // The palettes change the room the bottom bar leaves for the boards.
    this._recomputeBoardLayout();
    // Turning the feature off must also leave color mode, or clicks would
    // silently keep painting colors nobody can see.
    if (!on) this._selectHighlight(null);
    this._renderHighlights();
  };

  // Sync cell hover state across boards. When "setting-row-col-highlight"
  // is on, also bands the cursor's full row and column across every board
  // — read live off localStorage (no separate apply/re-render step needed,
  // same pattern as auto-fill-dots) so toggling it in Settings takes effect
  // on the very next hover, mid-session.
  p._setHoverSync = function (idx, on) {
    this._getCellsByIndex(idx).forEach(cell => {
      cell.classList.toggle('cell-hover-sync', on);
    });

    if (safeStorage.getItem('setting-row-col-highlight') !== 'true') return;
    const n = this.n;
    const row = Math.floor(idx / n);
    const col = idx % n;
    const lineIndices = new Set();
    for (let c = 0; c < n; c++) lineIndices.add(row * n + c);
    for (let r = 0; r < n; r++) lineIndices.add(r * n + col);
    lineIndices.delete(idx); // the cursor cell already has its own highlight
    lineIndices.forEach(i => {
      this._getCellsByIndex(i).forEach(cell => {
        cell.classList.toggle('cell-hover-line', on);
      });
    });
  };

  // --- Error Highlights ---

  p._applyErrorHighlights = function (errorIndices) {
    this._allCells.forEach(cell => {
      const idx = parseInt(cell.dataset.index);
      cell.classList.toggle('error-cell', errorIndices.has(idx));
    });
  };

  // --- Controls ---

  // Enable/disable undo and redo buttons based on history position.
  p.updateControls = function () {
    const undoDisabled = (this.historyIdx === 0);
    const redoDisabled = (this.historyIdx >= this.history.length - 1);
    document.querySelectorAll('.ctrl-undo').forEach(btn => btn.disabled = undoDisabled);
    document.querySelectorAll('.ctrl-redo').forEach(btn => btn.disabled = redoDisabled);
  };

  // Update loading state overlay and controls.
  p.setLoading = function (isLoading) {
    const ids = ['prev-puz', 'next-puz', 'puzzle-input', 'category-select', 'browse-btn'];
    ids.forEach(id => document.getElementById(id).disabled = isLoading);
    const classes = ['ctrl-hint', 'ctrl-check', 'ctrl-reset'];
    classes.forEach(cls => document.querySelectorAll(`.${cls}`).forEach(btn => btn.disabled = isLoading));
    const boardsWrapper = document.getElementById('boards-wrapper');
    boardsWrapper.style.opacity = isLoading ? '0.4' : '1';
    boardsWrapper.style.pointerEvents = isLoading ? 'none' : '';
  };

  // --- Solved Badge ---

  // Update solved badge visibility.
  p.updateSolvedUI = function () {
    const { storageManager } = this._deps;
    const solved = storageManager.getSolvedList();
    this._updateSolvedBadge(solved);
  };

  // Update opacity of the solved badge element.
  p._updateSolvedBadge = function (solved) {
    const badge = document.getElementById('solved-badge');
    badge.style.opacity = solved.includes(this.currentPuzzleUniqueId) ? '1' : '0';
  };

  // --- Hints ---

  // Highlight cells and display hint description.
  //
  // Each highlight/mark may carry its own `boards` array (which board(s)
  // that specific cell is actually about -- e.g. a cross-board rule's
  // source region lives on one board, but its row/column consequence is
  // board-agnostic and applies to all of them). Falls back to the hint's
  // own boardIdx, then to every board, so single-board rules (which never
  // set `boards`) render exactly as before.
  p.applyHintUI = function (hint) {
    const involvedBoards = new Set();

    // Tile outlines and region outlines are separate overlay elements (not
    // cell classes -- see _applyTileOutlines/_applyRegionOutlines), so they
    // don't get swept up by the class-based highlight loop below and need
    // their own accumulation guard: clear any leftovers from a PREVIOUS
    // hint before drawing this one's, since repeated Hint clicks call
    // applyHintUI without necessarily going through clearHintUI in between.
    this._clearTileOutlines();
    this._clearRegionOutlines();

    this._hintShowing = true;
    this._renderHighlights();

    for (const { idx, color, boards } of [...hint.highlights, ...hint.marks]) {
      const targetBoards = boards ?? (hint.boardIdx !== undefined ? [hint.boardIdx] : null);
      const cellsForIdx = this._getCellsByIndex(idx);
      // cellsForIdx is ordered by board index (0, 1, 2, ...), matching the
      // order boards were rendered in -- a board-specific hint can index
      // directly into it instead of re-querying the DOM per selector.
      const cells = targetBoards ? targetBoards.map(b => cellsForIdx[b]) : cellsForIdx;
      if (targetBoards) targetBoards.forEach(b => involvedBoards.add(b));
      for (const cell of cells) {
        // Only apply the color class if the cell exists and isn't a void square
        if (cell && !cell.classList.contains('cell--void')) {
          cell.classList.add(color);
        }
      }
    }

    if (hint.tileOutlines) this._applyTileOutlines(hint.tileOutlines);
    if (hint.regionOutlines) this._applyRegionOutlines(hint.regionOutlines);

    // Outlines name boards too. A nudge may carry nothing BUT outlines, and
    // tab mode must still flag the other board it refers to.
    for (const o of [...(hint.regionOutlines || []), ...(hint.tileOutlines || [])]) {
      if (o.boardIdx !== undefined) involvedBoards.add(o.boardIdx);
      (o.boards || []).forEach(b => involvedBoards.add(b));
    }

    if (document.body.classList.contains('tab-mode')) {
      if (hint.boardIdx !== undefined) {
        // Single-board hint: just switch straight to it.
        this._showBoard(hint.boardIdx + 1);
      } else {
        // Multi-board hint: don't yank the player off their current board
        // (there's only one board visible at a time in tab mode, and a
        // cross-board hint may span boards other than the active one).
        // Flag the swap button instead so it's obvious another board is
        // also part of this deduction.
        this._flagSwapButtonForHint(involvedBoards);
      }
    }

    let header = null;
    if (!hint.isNudge && hint.title) {
      let guideUrl = null;
      if (hint.guideDoc && hint.guideAnchor) {
        const currentParams = new URLSearchParams(window.location.search);
        const backBook = currentParams.get('book');
        const backPuzzle = currentParams.get('puzzle');
        const backQuery = backBook
          ? `&book=${encodeURIComponent(backBook)}${backPuzzle ? `&puzzle=${encodeURIComponent(backPuzzle)}` : ''}`
          : '';
        guideUrl = `doc.html?file=${encodeURIComponent(hint.guideDoc)}${backQuery}#${encodeURIComponent(hint.guideAnchor)}`;
      }
      header = { title: hint.title, guideUrl };
    }

    this.showToast(hint.description, "hint", 30000, null, header);
  };

  // Draws one colored, inset-bordered overlay box per { topLeftIdx, color }
  // entry, spanning the 2x2 area starting at that cell -- see the "Tiles"
  // rule family in solver-rules-multi-tiles.js. One overlay per board (tiles
  // are board-agnostic: the same row/column-based box applies to every
  // board's grid at once).
  //
  // Positioned with `position: absolute` (top/left set here, in
  // cell-size units; width/height and the inset are fixed in CSS) rather
  // than as a grid item spanning grid-row/grid-column. That looked
  // simpler at first -- no pixel math, just occupy the same 2x2 grid
  // area as the cells it outlines -- but a grid item with an EXPLICIT
  // position claims that area in the auto-placement algorithm BEFORE the
  // 81 auto-placed cell divs get laid out (CSS Grid places explicit-
  // position items first, regardless of DOM order), which visibly
  // corrupted the cells' positions (confirmed empirically: cells after
  // the outline's claimed area silently shifted over/wrapped). Absolute
  // positioning is pure decoration, entirely outside grid layout, so it
  // can't interfere with the cells no matter how many outlines are added.
  p._applyTileOutlines = function (tileOutlines) {
    for (const { topLeftIdx, color, boards, cells: shapeCells } of tileOutlines) {
      // A tile carrying its own `cells` is drawn as a shape hugging just
      // those cells (see _applyTileShape) instead of the fixed 2x2 box.
      if (shapeCells) { this._applyTileShape(shapeCells, color, boards); continue; }
      const row = Math.floor(topLeftIdx / this.n);
      const col = topLeftIdx % this.n;
      // `boards` (optional) limits the outline to those boards' copies of
      // the cell -- a region tile only means something on its own board.
      for (const cell of this._cellsOnBoards(topLeftIdx, boards)) {
        const grid = cell.parentElement;
        if (!grid) continue;
        const outline = document.createElement('div');
        outline.className = `tile-outline tile-outline-${color}`;
        // Shifted by the same 10%-of-a-cell inset .tile-outline's CSS
        // shrinks width/height by (2x that), so the box ends up
        // symmetrically inset on all four sides -- see style.css.
        outline.style.top = `calc(${row} * var(--cell-size) + var(--cell-size) * 0.1)`;
        outline.style.left = `calc(${col} * var(--cell-size) + var(--cell-size) * 0.1)`;
        grid.appendChild(outline);
        this._hintTileOutlineEls.push(outline);
      }
    }
  };

  // Draws a tile outline as an inset shape around exactly `cellIdxs` (a
  // connected set inside one 2x2 box: 1 cell, a domino, an L, or the whole
  // box), in the same look as the 2x2 box outline -- thin colored border,
  // inset by 10% of a cell. One absolutely positioned SVG per board, sized
  // to the shape's bounding box.
  p._applyTileShape = function (cellIdxs, color, boards) {
    const n = this.n;
    const rows = cellIdxs.map(i => Math.floor(i / n)), cols = cellIdxs.map(i => i % n);
    const r0 = Math.min(...rows), c0 = Math.min(...cols);
    const h = Math.max(...rows) - r0 + 1, w = Math.max(...cols) - c0 + 1;
    const local = new Set(cellIdxs.map(i => (Math.floor(i / n) - r0) * w + ((i % n) - c0)));
    const path = this._tileShapePath(local, w, h);

    for (const cell of this._cellsOnBoards(r0 * n + c0, boards)) {
      const grid = cell.parentElement;
      if (!grid) continue;
      const svg = svgEl('svg', {
        class: `tile-shape tile-shape-${color}`,
        viewBox: `0 0 ${w * 100} ${h * 100}`,
        preserveAspectRatio: 'none',
      });
      svg.style.top = `calc(${r0} * var(--cell-size))`;
      svg.style.left = `calc(${c0} * var(--cell-size))`;
      svg.style.width = `calc(${w} * var(--cell-size))`;
      svg.style.height = `calc(${h} * var(--cell-size))`;
      svg.appendChild(svgEl('path', { d: path }));
      grid.appendChild(svg);
      this._hintTileOutlineEls.push(svg);
    }
  };

  // Closed path (local units, 100 per cell) tracing the boundary of the
  // cells in `set` (indices r * w + c within a w x h box), pulled INSIDE by
  // 10 units on every side. Boundary edges are collected clockwise; each
  // vertex is then moved in by 10 along both adjoining edges' inward
  // normals (right for convex corners, and equally right for the inner
  // corner of an L). Collinear vertices are dropped first. Falls back to
  // the plain bounding rectangle if the shape isn't a single simple loop.
  p._tileShapePath = function (set, w, h) {
    const U = 100, M = 10;
    // Two diagonally opposite cells: a "bowtie" -- each cell's inset square,
    // joined through a narrow diagonal neck around their shared corner.
    // Local box is 2x2 (200 units); {1,2} is top-right + bottom-left, and
    // {0,3} is the mirror image.
    if (w === 2 && h === 2 && set.size === 2) {
      const pts = [
        [110, M], [200 - M, M], [200 - M, 90], [120, 90], [90, 120],
        [90, 200 - M], [M, 200 - M], [M, 110], [75, 110], [110, 75],
      ];
      if (set.has(1) && set.has(2)) return pts.map((q, i) => `${i ? 'L' : 'M'} ${q[0]} ${q[1]}`).join(' ') + ' Z';
      if (set.has(0) && set.has(3)) return pts.map((q, i) => `${i ? 'L' : 'M'} ${200 - q[0]} ${q[1]}`).join(' ') + ' Z';
    }
    const has = (r, c) => r >= 0 && c >= 0 && r < h && c < w && set.has(r * w + c);
    const next = new Map();   // "x,y" -> [x, y] of the edge's end
    let simple = true;
    const addEdge = (x1, y1, x2, y2) => {
      const k = `${x1},${y1}`;
      if (next.has(k)) simple = false;
      next.set(k, [x2, y2]);
    };
    for (const idx of set) {
      const r = Math.floor(idx / w), c = idx % w;
      if (!has(r - 1, c)) addEdge(c, r, c + 1, r);
      if (!has(r, c + 1)) addEdge(c + 1, r, c + 1, r + 1);
      if (!has(r + 1, c)) addEdge(c + 1, r + 1, c, r + 1);
      if (!has(r, c - 1)) addEdge(c, r + 1, c, r);
    }
    const rect = () => `M ${M} ${M} L ${w * U - M} ${M} L ${w * U - M} ${h * U - M} L ${M} ${h * U - M} Z`;
    if (!simple || next.size === 0) return rect();

    const [startKey] = next.keys();
    let verts = [];
    let key = startKey;
    do {
      const [x, y] = key.split(',').map(Number);
      verts.push([x, y]);
      const [nx, ny] = next.get(key);
      key = `${nx},${ny}`;
    } while (key !== startKey && verts.length <= next.size);
    if (verts.length !== next.size) return rect();

    const dir = (a, b) => [Math.sign(b[0] - a[0]), Math.sign(b[1] - a[1])];
    verts = verts.filter((v, i) => {
      const prev = verts[(i + verts.length - 1) % verts.length], nxt = verts[(i + 1) % verts.length];
      const din = dir(prev, v), dout = dir(v, nxt);
      return din[0] !== dout[0] || din[1] !== dout[1];
    });
    const pts = verts.map((v, i) => {
      const prev = verts[(i + verts.length - 1) % verts.length], nxt = verts[(i + 1) % verts.length];
      const din = dir(prev, v), dout = dir(v, nxt);
      // inward normal of a clockwise edge with direction (dx, dy) is (-dy, dx)
      const nin = [-din[1], din[0]], nout = [-dout[1], dout[0]];
      return [v[0] * U + M * (nin[0] + nout[0]), v[1] * U + M * (nin[1] + nout[1])];
    });
    return pts.map((p, i) => `${i ? 'L' : 'M'} ${p[0]} ${p[1]}`).join(' ') + ' Z';
  };

  p._clearTileOutlines = function () {
    for (const el of this._hintTileOutlineEls ?? []) el.remove();
    this._hintTileOutlineEls = [];
  };

  // Highlights the swap button when the active hint involves a board other
  // than the one currently showing, so the player knows to check it. Cleared
  // whenever the board is actually switched (see _showBoard).
  p._flagSwapButtonForHint = function (involvedBoards) {
    const swapBtn = document.getElementById('board-swap-btn');
    if (!swapBtn) return;
    const currentBoard = (this._activeTabBoard ?? 1) - 1;
    const hasOtherBoard = [...involvedBoards].some(b => b !== currentBoard);
    swapBtn.classList.toggle('board-tab--hint-flag', hasOtherBoard);
  };

  // Clear active hint highlights.
  p.clearHintUI = function () {
    this._hintDisplayed = false;
    this._allCells.forEach(cell => {
      cell.classList.remove(
        HINT_COLOR.SOURCE, HINT_COLOR.TARGET, HINT_COLOR.TARGET_STAR, HINT_COLOR.ERROR,
        ...HINT_SOURCE_VARIANTS
      );
    });
    this._clearTileOutlines();
    this._clearRegionOutlines();
    const swapBtn = document.getElementById('board-swap-btn');
    if (swapBtn) swapBtn.classList.remove('board-tab--hint-flag');
    if (this._hintShowing) {
      this._hintShowing = false;
      this._renderHighlights();
    }
  };

  // --- Toast Notifications ---

  // Show a dismissible toast notification, optionally with an inline action button
  // and/or a structured header ({ title, guideUrl }) for technique hints.
  p.showToast = function (message, type = 'info', duration = 2000, action = null, header = null) {
    const toast = document.getElementById('toast');
    this.activeToastType = type;
    toast.textContent = '';
    if (header?.title) {
      const headerEl = document.createElement('div');
      headerEl.className = 'toast-header';
      const titleEl = document.createElement('span');
      titleEl.className = 'toast-title';
      titleEl.textContent = header.title;
      headerEl.appendChild(titleEl);
      if (header.guideUrl) {
        const link = document.createElement('a');
        link.className = 'toast-guide-link';
        link.href = header.guideUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'Guide \u2197';
        link.addEventListener('click', (e) => e.stopPropagation());
        headerEl.appendChild(link);
      }
      toast.appendChild(headerEl);
      const bodyEl = document.createElement('div');
      bodyEl.className = 'toast-body';
      bodyEl.textContent = message;
      toast.appendChild(bodyEl);
    } else {
      toast.appendChild(document.createTextNode(message));
    }
    if (action?.label && typeof action.onClick === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action-btn';
      btn.textContent = action.label;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        action.onClick();
      });
      toast.appendChild(btn);
    }
    toast.className = '';
    toast.classList.add(`toast-${type}`, 'toast-hidden');
    if (header?.title) toast.classList.add('toast-rich');
    void toast.offsetHeight;
    toast.classList.remove('toast-hidden');
    this.toastBirthTime = Date.now();

    toast.onclick = () => {
      if (Date.now() - this.toastBirthTime < 500) return;
      toast.classList.add('toast-hidden');
    };
    clearTimeout(this.toastTimeout);
    this.toastTimeout = setTimeout(() => {
      toast.classList.add('toast-hidden');
    }, duration);
  };

  p.hideToast = function () {
    this.activeToastType = null;
    document.getElementById('toast').classList.add('toast-hidden');
  };

  // --- Global UI State ---

  p._applyDarkMode = function (on) {
    document.documentElement.setAttribute('data-theme', on ? 'dark' : '');
    // The regionless help-rule text names void cells' color (black/white),
    // which flips with the theme -- refresh it live rather than leaving it
    // stale until the next puzzle load. No-ops safely before any puzzle
    // has loaded (_updateStarsBadges checks for its DOM targets).
    this._updateStarsBadges?.();
  };

  // Apply the "Button placement" setting ('top', 'both' or 'floating') --
  // for puzzles whose boards are tall enough to scroll the top bar out of
  // view. 'both' shows a duplicate bar (and palette) below the boards;
  // 'floating' pins the top bar to the top of the screen. See #controls-bottom
  // and .top-bar in style.css for how the classes actually take effect.
  p._applyControlsPlacement = function (placement) {
    document.body.classList.toggle('show-bottom-controls', placement === 'both');
    document.body.classList.toggle('floating-controls', placement === 'floating');
    this._syncPaletteVisibility();
    // The bottom bar eats into the vertical space _recomputeBoardLayout
    // measures for the >=900px grid layout, so a live change needs to
    // reshuffle board sizing, not just visibility.
    this._recomputeBoardLayout();
  };

  p._applyTabMode = function (on) {
    const isTabNeeded = on && this.regions && this.regions.length > 1;
    document.body.classList.toggle('tab-mode', isTabNeeded);
    const tabs = document.getElementById('board-tabs');
    tabs.setAttribute('aria-hidden', isTabNeeded ? 'false' : 'true');

    if (isTabNeeded) {
      const total = this.regions.length;
      const initial = (this._activeTabBoard >= 1 && this._activeTabBoard <= total) ? this._activeTabBoard : 1;
      this._showBoard(initial);
    } else {
      document.querySelectorAll('.board-container').forEach(el => {
        el.classList.remove('tab-visible');
      });
    }

    // Bind swap button click handler.
    const swapBtn = document.getElementById('board-swap-btn');
    if (swapBtn) {
      if (this.regions && this.regions.length <= 1) {
        swapBtn.style.display = 'none';
      } else {
        swapBtn.style.display = '';
      }
      swapBtn.onclick = () => {
        const total = this.regions ? this.regions.length : 2;
        const nextBoard = ((this._activeTabBoard ?? 1) % total) + 1;
        this._showBoard(nextBoard);
      };
    }

    // Tab mode changes how many boards are ever visible at once (1,
    // instead of every board), which is exactly what the >=900px grid
    // layout sizes around -- recompute so a wide-screen player who turns
    // this on gets one big board instead of a small multi-board grid.
    // _renderBoards calls _applyTabMode unconditionally on every puzzle
    // load, so this also covers the initial per-puzzle sizing pass --
    // no separate call needed there.
    this._recomputeBoardLayout();
  };

  // --- Board Layout Sizing (>=900px row-wrapping grid) ---
  //
  // Below the min-width:900px breakpoint, #boards-wrapper stacks boards in
  // a single column and CSS alone sizes cells (see style.css's :root and
  // max-width:600px --cell-size formulas) -- each board just gets the full
  // available width, no board-count math needed.
  //
  // At >=900px, boards wrap into a row-by-row grid instead, and how many
  // fit per row depends on this puzzle's own N and board count against the
  // ACTUAL available box -- something a fixed vw/vh CSS formula can only
  // approximate (see the min-width:900px block's own comment for how that
  // used to go wrong: assuming a board-count-only "boards per row" guess,
  // e.g. ceil(sqrt(3)) = 2 for a 3-board puzzle, regardless of whether 3
  // boards might easily fit on one row at that size -- sizing for a
  // 2-row layout that then never actually renders, wasting space on both
  // axes). So this measures the real thing instead:
  //  - the real available width: #boards-wrapper's own clientWidth (already
  //    nets out page padding/max-width, unlike a vw guess),
  //  - the real available height: window.innerHeight minus #boards-wrapper's
  //    own getBoundingClientRect().top (nets out the ACTUAL rendered header
  //    and controls above it, not a guessed chrome-height constant) minus
  //    whatever's reserved below it (the bottom control bar, if the
  //    "Top & bottom" button placement is on, else a little breathing room),
  //  - the real column/row gaps, read live via getComputedStyle so this
  //    stays in sync if that CSS value ever changes.
  //
  // Then it decides how many boards sit per row from WIDTH ALONE: the
  // most that fit without any cell dropping below MIN_CELL. Only once
  // that's fixed does height come in, as a cap on cell size -- and only
  // when there's a single row of boards, since that's the only
  // arrangement where avoiding a page scroll is actually the goal; once
  // multiple rows are unavoidable, scrolling between them is normal (see
  // this function's own comment further down for why capping every row
  // was itself a bug). Row count never changes because of height. That
  // split matters, not just for clean code: an
  // earlier version picked whichever (per-row count, cell size) pair
  // MAXIMIZED cell size outright, height included, which is a
  // non-monotonic function of the available box -- e.g. dragging a
  // window's corner smaller shrinks both width and height together, and
  // 2-per-row can lose to 3-per-row purely because 2 rows' worth of
  // height stopped fitting, even though 3-per-row is narrower "progress"
  // in the wrong direction. That showed up as real, reported jank: boards
  // would jump from 3 per row to 2 mid-drag, then SNAP BACK to 3 the
  // moment the drag ended and the debounced recompute ran once more
  // against the final, smaller box. Width-only row-count avoids this
  // entirely -- it can only ever go DOWN as the window narrows, never
  // back up, regardless of what height is doing.
  //
  // "Actually fits" per row is computed the SAME way #boards-wrapper's
  // own flex-wrap will lay them out (available width / one board's
  // footprint, rounded down), so the assumed per-row count and the real
  // rendered one can't disagree the way the old ceil(sqrt(count)) guess
  // could. That also means no CSS layout change was needed here --
  // #boards-wrapper keeps its existing flex-wrap (including its nice
  // centered-last-row behavior); only the cell size fed into it changes.
  //
  // Tab mode only ever shows one board at a time, so it sizes as if
  // board count were 1 (one big board) rather than the puzzle's real
  // count -- see the call site in _applyTabMode above.
  //
  // Runs once per puzzle load (via _applyTabMode) and again on resize
  // (see setupGlobalListeners in input.js) and whenever the bottom
  // control bar's visibility changes (_applyControlsPlacement) -- both
  // affect the available box this measures.
  p._recomputeBoardLayout = function () {
    const wrapper = document.getElementById('boards-wrapper');
    if (!wrapper || !this.n || !this.regions) return;

    const root = document.documentElement;
    if (!isDesktopWidth()) {
      // Hand sizing back to the stacked-layout CSS formulas.
      root.style.removeProperty('--cell-size');
      root.style.removeProperty('--boards-per-row');
      return;
    }

    const isTabActive = document.body.classList.contains('tab-mode');
    const boardCount = isTabActive ? 1 : this.regions.length;

    const wrapperStyle = getComputedStyle(wrapper);
    const colGap = parseFloat(wrapperStyle.columnGap) || 0;
    const availableWidth = wrapper.clientWidth;

    const bottomControls = document.getElementById('controls-bottom');
    const bottomVisible = bottomControls && getComputedStyle(bottomControls).display !== 'none';
    const bottomPalette = document.getElementById('highlight-palette-bottom');
    const bottomPaletteVisible = bottomPalette && !bottomPalette.hidden;
    // 20px covers #controls-bottom's own margin-block (and likewise the
    // bottom palette's top margin); 24px is just breathing room at the
    // bottom of the page when they're hidden. Neither of these accounts
    // for the hint toast (a `position: fixed` overlay, so it never affects
    // the controls bar's own layout) -- that's what COMPACT_TOAST_RESERVE
    // is for, added only under the "Compact" board size setting (see its
    // own comment above).
    const bottomReserve = (bottomVisible
      ? bottomControls.getBoundingClientRect().height + 20
        + (bottomPaletteVisible ? bottomPalette.getBoundingClientRect().height + 20 : 0)
      : 24) + (isCompactCellSize() ? COMPACT_TOAST_RESERVE : 0);
    // getBoundingClientRect().top is relative to the current SCROLL
    // POSITION, not the page -- adding window.scrollY converts it to the
    // wrapper's fixed distance from the top of the document, so this comes
    // out the same regardless of where the page happens to be scrolled
    // when a puzzle loads (a real reported bug: navigating to a new
    // puzzle while scrolled down measured a shorter, scroll-shrunk "top"
    // and so a taller availableHeight, sizing boards bigger than the
    // viewport could actually fit and pushing the controls off-screen).
    const wrapperDocTop = wrapper.getBoundingClientRect().top + window.scrollY;
    // clientHeight, not window.innerHeight: iOS Safari shrinks the latter
    // while pinch-zoomed, which would shrink the boards under the player.
    const availableHeight = root.clientHeight - wrapperDocTop - bottomReserve;

    // Same (grid-n + 1) convention as the CSS formulas: always reserve the
    // row-label column's width/height, whether or not the "Axis labels"
    // setting is actually on, so toggling it doesn't reflow every board.
    const unitsPerBoard = this.n + 1;
    const MIN_CELL = 28;
    // MAX_CELL (module-level, above) is a sanity cap -- purely
    // aesthetic/usability past this, not a space constraint. Same 90px
    // regardless of the "Board size" setting; see its own comment above
    // for why that setting affects bottomReserve instead.
    const cellFromWidth = (perRow) => (availableWidth - (perRow - 1) * colGap) / perRow / unitsPerBoard;

    // Width alone decides perRow: the most boards that fit per row
    // without any cell dropping below MIN_CELL. Starting from
    // boardCount and counting down means the first candidate that
    // clears MIN_CELL is also the largest one that does.
    let perRow = 1;
    for (let candidate = boardCount; candidate >= 1; candidate--) {
      if (cellFromWidth(candidate) >= MIN_CELL) {
        perRow = candidate;
        break;
      }
    }

    // Height only ever caps cell size for that fixed row count -- it
    // never feeds back into perRow (see this function's comment for why).
    // But it only applies AT ALL when there's a single row: the point of
    // the cap is to keep one full row of boards from forcing a page
    // scroll to see the bottom of it, which stops being the relevant
    // question once boards are ALREADY going to need more than one row
    // -- at that point the player scrolls between rows regardless (same
    // as the stacked mobile layout, uncontroversially), so capping cell
    // size for a 2nd or 3rd row too just makes every board needlessly
    // tiny despite plenty of width being free next to them (a real
    // reported bug: at the width where 3 boards no longer fit even 2 per
    // row, each of the resulting 3 stacked single-board "rows" was
    // capped to roughly availableHeight/3, even though nothing else was
    // competing for that width).
    const rows = Math.ceil(boardCount / perRow);
    const cellFromHeight = rows === 1
      ? availableHeight / unitsPerBoard
      : Infinity;
    const cellSize = Math.max(MIN_CELL, Math.min(cellFromWidth(perRow), cellFromHeight, MAX_CELL));

    root.style.setProperty('--cell-size', `${Math.floor(cellSize)}px`);
    root.style.setProperty('--boards-per-row', perRow);
  };

  // The "Board size" setting only has any effect above DESKTOP_BREAKPOINT
  // (below it, cell size comes entirely from style.css's own formulas,
  // which don't consult this setting at all) -- so the row that controls
  // it is hidden below that width rather than left visible-but-inert.
  // Called once at settings setup and again on every resize (same
  // listener that drives _recomputeBoardLayout, input.js), so it stays
  // correct even for the rare case of a desktop window resized narrower
  // while the settings modal happens to be open.
  p._updateCellSizeSettingVisibility = function () {
    const row = document.getElementById('setting-cell-size-row');
    if (row) row.hidden = !isDesktopWidth();
  };

  p._showBoard = function (boardNum) {
    const total = this.regions ? this.regions.length : 2;
    const clamped = (boardNum >= 1 && boardNum <= total) ? boardNum : 1;
    this._activeTabBoard = clamped;
    document.querySelectorAll('.board-container').forEach((el, i) => {
      const isVisible = (i + 1) === clamped;
      el.classList.toggle('tab-visible', isVisible);
    });
    const swapBtn = document.getElementById('board-swap-btn');
    if (swapBtn) {
      const targetBoard = (clamped % total) + 1;
      swapBtn.textContent = `Swap to Board ${targetBoard}`;
      swapBtn.classList.remove('board-tab--hint-flag');
    }
  };

  p._applyShowTimer = function (on) {
    const timerContainer = document.getElementById('timer-container');
    if (timerContainer) {
      timerContainer.style.display = on ? 'flex' : 'none';
    }
  };

  p._updateTimerDisplay = function (seconds) {
    const display = document.getElementById('timer-display');
    if (!display) return;

    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;

    let timeStr = "";
    if (hrs > 0) {
      timeStr += `${String(hrs).padStart(2, '0')}:`;
    }
    timeStr += `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    display.textContent = timeStr;
  };
}
