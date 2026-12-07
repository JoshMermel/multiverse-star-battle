#!/usr/bin/env node
// Render standalone light-theme SVG illustrations for the solving guides
// (how_to_solve.md, how_to_solve2.md, design.md) from tools/guide_diagrams.json
// into images/<id>.svg, using the live PuzzleSolver so every diagram is
// reproducible and guaranteed to match the current app visuals.
//
// Usage:
//   node tools/render_guide_images.mjs [--dump] [--only id1,id2]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CELL, HINT_COLOR } from '../constants.js';
import { PuzzleSolver } from '../solver.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(__dirname, 'guide_diagrams.json');
const OUT_DIR = path.join(ROOT, 'images');

const SOURCE_FILL = {
  'hint-source-blue': 'rgba(0,123,255,0.25)',
  'hint-source-brown': 'rgba(139,90,43,0.25)',
  'hint-source-cyan': 'rgba(6,182,212,0.28)',
  'hint-source-pink': 'rgba(236,72,153,0.22)',
  'hint-target-green': 'rgba(0,123,255,0.25)',
  'hint-error-red': 'rgba(255,0,0,0.22)',
};

const OUTLINE_COLOR = {
  blue: '#007bff',
  brown: '#8b5a2b',
  cyan: '#06b6d4',
  pink: '#ec4899',
  amber: '#e08e00',
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const hdr = lines[0].split(',');
  return lines.slice(1).map((line) => {
    const cols = line.split(',');
    const row = Object.fromEntries(hdr.map((h, i) => [h, cols[i] ?? '']));
    const boards = hdr.filter((h) => /^board_\d+$/.test(h)).map((h) => row[h]).filter(Boolean);
    return {
      name: row.name,
      N: Number(row.N),
      boards,
      solution: row.solution,
      tier: row.tier,
    };
  });
}

function cellName(idx, n) {
  const r = Math.floor(idx / n);
  const c = idx % n;
  return `${String.fromCharCode(65 + c)}${r + 1}`;
}

function parseCellRef(ref, n) {
  if (typeof ref === 'number') return ref;
  const m = /^([A-Z])(\d+)$/i.exec(String(ref).trim());
  if (!m) throw new Error(`Invalid cell ref: ${ref}`);
  const c = m[1].toUpperCase().charCodeAt(0) - 65;
  const r = Number(m[2]) - 1;
  if (r < 0 || r >= n || c < 0 || c >= n) throw new Error(`Out-of-bounds cell ref ${ref} for N=${n}`);
  return r * n + c;
}

// 5-point star polygon matching style.css's .hint-target-green::before clip-path.
function starPoints(cx, cy, size) {
  const raw = [
    [0.50, 0.00], [0.61, 0.35], [0.98, 0.35], [0.68, 0.57], [0.79, 0.91],
    [0.50, 0.70], [0.21, 0.91], [0.32, 0.57], [0.02, 0.35], [0.39, 0.35],
  ];
  const x0 = cx - size / 2;
  const y0 = cy - size / 2;
  return raw.map(([px, py]) => `${(x0 + px * size).toFixed(2)},${(y0 + py * size).toFixed(2)}`).join(' ');
}

// Exact port of renderer.js's _tileShapePath (100 units per cell, 10-unit inset).
function tileShapePath(set, w, h) {
  const U = 100;
  const M = 10;
  if (w === 2 && h === 2 && set.size === 2) {
    const pts = [
      [110, M], [200 - M, M], [200 - M, 90], [120, 90], [90, 120],
      [90, 200 - M], [M, 200 - M], [M, 110], [75, 110], [110, 75],
    ];
    if (set.has(1) && set.has(2)) return pts.map((q, i) => `${i ? 'L' : 'M'} ${q[0]} ${q[1]}`).join(' ') + ' Z';
    if (set.has(0) && set.has(3)) return pts.map((q, i) => `${i ? 'L' : 'M'} ${200 - q[0]} ${q[1]}`).join(' ') + ' Z';
  }
  const has = (r, c) => r >= 0 && c >= 0 && r < h && c < w && set.has(r * w + c);
  const next = new Map();
  let simple = true;
  const addEdge = (x1, y1, x2, y2) => {
    const k = `${x1},${y1}`;
    if (next.has(k)) simple = false;
    next.set(k, [x2, y2]);
  };
  for (const idx of set) {
    const r = Math.floor(idx / w);
    const c = idx % w;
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
    const prev = verts[(i + verts.length - 1) % verts.length];
    const nxt = verts[(i + 1) % verts.length];
    const din = dir(prev, v);
    const dout = dir(v, nxt);
    return din[0] !== dout[0] || din[1] !== dout[1];
  });
  const pts = verts.map((v, i) => {
    const prev = verts[(i + verts.length - 1) % verts.length];
    const nxt = verts[(i + 1) % verts.length];
    const din = dir(prev, v);
    const dout = dir(v, nxt);
    const nin = [-din[1], din[0]];
    const nout = [-dout[1], dout[0]];
    return [v[0] * U + M * (nin[0] + nout[0]), v[1] * U + M * (nin[1] + nout[1])];
  });
  return pts.map((pt, i) => `${i ? 'L' : 'M'} ${pt[0]} ${pt[1]}`).join(' ') + ' Z';
}

function getRuleList(solver) {
  return solver.starsPerGroup === 1
    ? solver._getSingleStarRuleList()
    : solver._getMultiStarRuleList();
}

function runRuleByKey(solver, ruleKey) {
  const entry = getRuleList(solver).find((r) => r.key === ruleKey);
  if (!entry) throw new Error(`Unknown ruleKey: ${ruleKey}`);
  const hints = entry.fn();
  if (!hints || hints.length === 0) return [];
  for (const h of hints) h.ruleKey = ruleKey;
  return hints;
}

function applyHintToState(state, hint, solution) {
  let changed = false;
  for (const m of [...(hint.marks || []), ...(hint.highlights || []).filter((h) => h.color === HINT_COLOR.TARGET_STAR)]) {
    if (state[m.idx] !== CELL.NONE) continue;
    if (hint.ruleKey === 'fromSolution') {
      state[m.idx] = solution[m.idx] === 'x' ? CELL.STAR : CELL.DOT;
      return true;
    }
    state[m.idx] = m.color === HINT_COLOR.TARGET_STAR ? CELL.STAR : CELL.DOT;
    changed = true;
  }
  return changed;
}

function resolveDiagram(spec, bookCache) {
  if (!bookCache.has(spec.book)) {
    const csvPath = path.join(ROOT, 'data', `${spec.book}.csv`);
    bookCache.set(spec.book, parseCsv(fs.readFileSync(csvPath, 'utf8')));
  }
  const puzzles = bookCache.get(spec.book);
  const puz = puzzles[spec.puzzle - 1];
  if (!puz) throw new Error(`${spec.id}: puzzle #${spec.puzzle} not found in ${spec.book}`);

  const n = puz.N;
  const starsPerGroup = Math.round([...puz.solution].filter((c) => c === 'x').length / n);
  const state = Array(n * n).fill(CELL.NONE);
  const game = { n, starsPerGroup, regions: puz.boards, state, solution: puz.solution };
  const solver = new PuzzleSolver(game);
  // Deterministic: never shuffle hint candidates so outputs are byte-reproducible.
  solver._shuffle = (arr) => arr;

  let stoppedHint = null;

  if (spec.preState) {
    for (const [ref, kind] of spec.preState) {
      const idx = parseCellRef(ref, n);
      state[idx] = kind === 'star' ? CELL.STAR : CELL.DOT;
    }
  } else if (typeof spec.steps === 'number') {
    for (let s = 0; s < spec.steps; s++) {
      const h = solver.getHint();
      if (!h || h.ruleKey === 'alreadySolved' || h.ruleKey === 'checkForErrors') break;
      if (!applyHintToState(state, h, puz.solution)) break;
    }
  } else if (spec.stopBeforeRule) {
    const wantOcc = spec.occurrence ?? 1;
    let seenOcc = 0;
    for (let s = 0; s < 300; s++) {
      const h = solver.getHint();
      if (!h || h.ruleKey === 'alreadySolved' || h.ruleKey === 'checkForErrors') {
        throw new Error(`${spec.id}: never reached ${spec.stopBeforeRule} on ${spec.book}#${spec.puzzle}`);
      }
      if (h.ruleKey === spec.stopBeforeRule) {
        seenOcc++;
        if (seenOcc === wantOcc) {
          stoppedHint = h;
          break;
        }
      }
      if (!applyHintToState(state, h, puz.solution)) break;
    }
    if (!stoppedHint) {
      throw new Error(`${spec.id}: reached step limit before ${spec.stopBeforeRule} on ${spec.book}#${spec.puzzle}`);
    }
  }

  // Optional extra manual cells applied after stepping (e.g. speculative star in 1_lookahead_2).
  if (spec.extraCells) {
    for (const [ref, kind] of spec.extraCells) {
      const idx = parseCellRef(ref, n);
      state[idx] = kind === 'star' ? CELL.STAR : CELL.DOT;
    }
  }

  let hint = null;
  if (spec.noHint) {
    hint = null;
  } else if (spec.customHint) {
    const ch = spec.customHint;
    hint = {
      description: ch.description || '',
      boardIdx: ch.boardIdx,
      highlights: (ch.highlights || []).map((h) => ({ ...h, idx: parseCellRef(h.idx, n) })),
      marks: (ch.marks || []).map((m) => ({ ...m, idx: parseCellRef(m.idx, n) })),
      regionOutlines: (ch.regionOutlines || []).map((o) => ({
        ...o,
        indices: o.indices.map((ref) => parseCellRef(ref, n)),
      })),
      tileOutlines: (ch.tileOutlines || []).map((t) => ({
        ...t,
        topLeftIdx: t.topLeftIdx !== undefined ? parseCellRef(t.topLeftIdx, n) : undefined,
        cells: t.cells ? t.cells.map((ref) => parseCellRef(ref, n)) : undefined,
      })),
    };
  } else if (spec.combineRules) {
    hint = { description: '', highlights: [], marks: [], regionOutlines: [], tileOutlines: [], boardIdx: undefined };
    for (const rSpec of spec.combineRules) {
      const rKey = typeof rSpec === 'string' ? rSpec : rSpec.rule;
      const rIdx = typeof rSpec === 'string' ? 0 : (rSpec.hintIndex ?? 0);
      const list = runRuleByKey(solver, rKey);
      const picked = list[rIdx];
      if (!picked) throw new Error(`${spec.id}: combineRules ${rKey}[${rIdx}] returned nothing`);
      const applyBoards = (entry) => (
        entry.boards !== undefined ? entry
          : picked.boardIdx !== undefined ? { ...entry, boards: [picked.boardIdx] }
          : entry
      );
      hint.highlights.push(...(picked.highlights || []).map(applyBoards));
      hint.marks.push(...(picked.marks || []).map(applyBoards));
      hint.regionOutlines.push(...(picked.regionOutlines || []));
      hint.tileOutlines.push(...(picked.tileOutlines || []));
    }
  } else if (spec.showRule) {
    const list = runRuleByKey(solver, spec.showRule);
    const idx = spec.hintIndex ?? 0;
    hint = list[idx];
    if (!hint) {
      throw new Error(`${spec.id}: showRule ${spec.showRule}[${idx}] returned nothing (total=${list.length})`);
    }
  } else {
    hint = stoppedHint ?? solver.getHint();
    if (typeof spec.hintIndex === 'number' && spec.hintIndex > 0) {
      const list = runRuleByKey(solver, hint.ruleKey);
      hint = list[spec.hintIndex];
      if (!hint) throw new Error(`${spec.id}: hintIndex ${spec.hintIndex} out of range for ${stoppedHint?.ruleKey}`);
    }
  }

  return { n, boards: puz.boards, state, hint, puz };
}

function renderSvg({ n, boards, state, hint }) {
  const numBoards = boards.length;
  // Choose a crisp cell size scaled to grid size & board count.
  const S = n <= 8 ? 44 : n <= 10 ? 38 : n <= 12 ? 34 : 30;
  const AXIS = Math.round(S * 0.62);
  const TITLE_H = numBoards > 1 ? 30 : 6;
  const PAD = 16;
  const BOARD_GAP = numBoards > 2 ? 22 : 28;
  const gridPx = n * S;
  const boardW = AXIS + gridPx;
  const boardH = TITLE_H + AXIS + gridPx;

  const totalW = PAD * 2 + numBoards * boardW + (numBoards - 1) * BOARD_GAP;
  const totalH = PAD * 2 + boardH;

  // Per-board hint layers collected from hint object.
  const cellFillByBoard = Array.from({ length: numBoards }, () => new Map());
  const cellMarkByBoard = Array.from({ length: numBoards }, () => new Map());
  const regionOutlinesByBoard = Array.from({ length: numBoards }, () => []);
  const tileOutlinesByBoard = Array.from({ length: numBoards }, () => []);

  if (hint) {
    const addCell = (list, isMark) => {
      for (const entry of list || []) {
        const targetBoards = entry.boards
          ?? (hint.boardIdx !== undefined ? [hint.boardIdx] : Array.from({ length: numBoards }, (_, b) => b));
        for (const b of targetBoards) {
          if (b < 0 || b >= numBoards) continue;
          if (boards[b][entry.idx] === '*') continue;
          if (entry.color === HINT_COLOR.TARGET || entry.color === HINT_COLOR.TARGET_STAR) {
            cellMarkByBoard[b].set(entry.idx, entry.color);
            if (entry.color === HINT_COLOR.TARGET_STAR && !cellFillByBoard[b].has(entry.idx)) {
              cellFillByBoard[b].set(entry.idx, SOURCE_FILL[HINT_COLOR.TARGET_STAR]);
            }
          } else if (SOURCE_FILL[entry.color]) {
            cellFillByBoard[b].set(entry.idx, SOURCE_FILL[entry.color]);
          }
          if (isMark && entry.color === HINT_COLOR.ERROR) {
            cellFillByBoard[b].set(entry.idx, SOURCE_FILL[HINT_COLOR.ERROR]);
          }
        }
      }
    };
    addCell(hint.highlights, false);
    addCell(hint.marks, true);

    for (const ro of hint.regionOutlines || []) {
      const targetBoards = ro.boardIdx !== undefined ? [ro.boardIdx]
        : (ro.boards ?? Array.from({ length: numBoards }, (_, b) => b));
      for (const b of targetBoards) {
        if (b >= 0 && b < numBoards) regionOutlinesByBoard[b].push(ro);
      }
    }
    for (const to of hint.tileOutlines || []) {
      const targetBoards = to.boards ?? Array.from({ length: numBoards }, (_, b) => b);
      for (const b of targetBoards) {
        if (b >= 0 && b < numBoards) tileOutlinesByBoard[b].push(to);
      }
    }
  }

  const parts = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif">`,
    `<rect width="${totalW}" height="${totalH}" fill="#ffffff"/>`
  );

  const wallStroke = +(S * 0.07).toFixed(2);
  const outlineStroke = +(S * 0.16).toFixed(2);
  const tileStroke = +Math.max(2, S * 0.055).toFixed(2);
  const axisFont = Math.max(10, Math.round(S * 0.34));
  const dotR = +(S * 0.085).toFixed(2);
  const yellowR = +(S * 0.30).toFixed(2);
  const starSize = S * 0.62;
  const greenStarSize = S * 0.84;

  for (let b = 0; b < numBoards; b++) {
    const bx = PAD + b * (boardW + BOARD_GAP);
    const by = PAD;
    const gx = bx + AXIS;
    const gy = by + TITLE_H + AXIS;
    const regionMap = boards[b];

    parts.push(`<g transform="translate(${bx},${by})">`);
    if (numBoards > 1) {
      parts.push(`<text x="${AXIS}" y="18" font-size="16" font-weight="700" fill="#111111">Board ${b + 1}</text>`);
    }

    // Column & row axis labels
    parts.push(`<g font-size="${axisFont}" font-weight="600" fill="#555555" text-anchor="middle" dominant-baseline="central">`);
    for (let c = 0; c < n; c++) {
      const lx = AXIS + c * S + S / 2;
      const ly = TITLE_H + AXIS / 2;
      parts.push(`<text x="${lx}" y="${ly}">${String.fromCharCode(65 + c)}</text>`);
    }
    for (let r = 0; r < n; r++) {
      const lx = AXIS / 2;
      const ly = TITLE_H + AXIS + r * S + S / 2;
      parts.push(`<text x="${lx}" y="${ly}">${r + 1}</text>`);
    }
    parts.push('</g>');

    // Grid group rooted at (AXIS, TITLE_H + AXIS)
    parts.push(`<g transform="translate(${AXIS},${TITLE_H + AXIS})">`);
    parts.push(`<rect x="0" y="0" width="${gridPx}" height="${gridPx}" fill="#ffffff"/>`);

    // 1. Cell fills (hint source tints)
    const fills = cellFillByBoard[b];
    for (let i = 0; i < n * n; i++) {
      if (regionMap[i] === '*' || !fills.has(i)) continue;
      const r = Math.floor(i / n);
      const c = i % n;
      parts.push(`<rect x="${c * S}" y="${r * S}" width="${S}" height="${S}" fill="${fills.get(i)}"/>`);
    }

    // 2. Thin internal grid lines
    let thinPath = '';
    for (let k = 1; k < n; k++) {
      thinPath += `M ${k * S} 0 V ${gridPx} M 0 ${k * S} H ${gridPx} `;
    }
    parts.push(`<path d="${thinPath.trim()}" stroke="#cccccc" stroke-width="1" fill="none"/>`);

    // 3. Void cells (drawn over thin grid lines so no faint borders show inside void blocks)
    for (let i = 0; i < n * n; i++) {
      if (regionMap[i] !== '*') continue;
      const r = Math.floor(i / n);
      const c = i % n;
      parts.push(`<rect x="${c * S}" y="${r * S}" width="${S}" height="${S}" fill="#111111"/>`);
    }

    // 4. Hint target marks (yellow dot circle / green star)
    const marks = cellMarkByBoard[b];
    for (const [idx, color] of marks) {
      const r = Math.floor(idx / n);
      const c = idx % n;
      const cx = c * S + S / 2;
      const cy = r * S + S / 2;
      if (color === HINT_COLOR.TARGET) {
        parts.push(`<circle cx="${cx}" cy="${cy}" r="${yellowR}" fill="rgba(255,255,0,0.68)"/>`);
      } else if (color === HINT_COLOR.TARGET_STAR) {
        parts.push(`<polygon points="${starPoints(cx, cy, greenStarSize)}" fill="rgba(0,140,0,0.9)"/>`);
      }
    }

    // 5. Placed stars and dots
    for (let i = 0; i < n * n; i++) {
      if (regionMap[i] === '*') continue;
      const r = Math.floor(i / n);
      const c = i % n;
      const cx = c * S + S / 2;
      const cy = r * S + S / 2;
      if (state[i] === CELL.STAR) {
        parts.push(`<polygon points="${starPoints(cx, cy, starSize)}" fill="#111111"/>`);
      } else if (state[i] === CELL.DOT) {
        parts.push(`<circle cx="${cx}" cy="${cy}" r="${dotR}" fill="#555555"/>`);
      }
    }

    // 6. Thick black region walls + outer border
    let wallPath = '';
    for (let i = 0; i < n * n; i++) {
      const r = Math.floor(i / n);
      const c = i % n;
      const x2 = (c + 1) * S;
      const y2 = (r + 1) * S;
      if (c < n - 1 && regionMap[i] !== regionMap[i + 1]) {
        wallPath += `M ${x2} ${r * S} V ${y2} `;
      }
      if (r < n - 1 && regionMap[i] !== regionMap[i + n]) {
        wallPath += `M ${c * S} ${y2} H ${x2} `;
      }
    }
    if (wallPath) {
      parts.push(`<path d="${wallPath.trim()}" stroke="#000000" stroke-width="${wallStroke}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`);
    }
    parts.push(`<rect x="0" y="0" width="${gridPx}" height="${gridPx}" fill="none" stroke="#000000" stroke-width="${wallStroke}"/>`);

    // 7. Colored region / line outlines (hints)
    for (const ro of regionOutlinesByBoard[b]) {
      const set = new Set(ro.indices);
      const stroke = OUTLINE_COLOR[ro.color] ?? OUTLINE_COLOR.blue;
      let d = '';
      if (ro.inset && set.size > 0) {
        const rows = [...set].map((i) => Math.floor(i / n));
        const cols = [...set].map((i) => i % n);
        const inset = S * 0.15;
        const x1 = +(Math.min(...cols) * S + inset).toFixed(2);
        const y1 = +(Math.min(...rows) * S + inset).toFixed(2);
        const x2 = +((Math.max(...cols) + 1) * S - inset).toFixed(2);
        const y2 = +((Math.max(...rows) + 1) * S - inset).toFixed(2);
        d = `M ${x1} ${y1} L ${x2} ${y1} L ${x2} ${y2} L ${x1} ${y2} Z`;
      } else {
        for (const i of set) {
          const r = Math.floor(i / n);
          const c = i % n;
          const x1 = c * S;
          const y1 = r * S;
          const x2 = x1 + S;
          const y2 = y1 + S;
          if (r === 0 || !set.has(i - n)) d += `M ${x1} ${y1} H ${x2} `;
          if (r === n - 1 || !set.has(i + n)) d += `M ${x1} ${y2} H ${x2} `;
          if (c === 0 || !set.has(i - 1)) d += `M ${x1} ${y1} V ${y2} `;
          if (c === n - 1 || !set.has(i + 1)) d += `M ${x2} ${y1} V ${y2} `;
        }
      }
      if (!d) continue;
      const dash = ro.inset ? ` stroke-dasharray="${(S * 0.30).toFixed(2)} ${(S * 0.22).toFixed(2)}"` : '';
      parts.push(`<path d="${d.trim()}" stroke="${stroke}" stroke-opacity="0.68" stroke-width="${outlineStroke}" stroke-linecap="round" stroke-linejoin="round" fill="none"${dash}/>`);
    }

    // 8. Tile outlines (2x2 inset boxes or polygon shapes)
    for (const to of tileOutlinesByBoard[b]) {
      const stroke = OUTLINE_COLOR[to.color] ?? OUTLINE_COLOR.blue;
      if (to.cells) {
        const rows = to.cells.map((i) => Math.floor(i / n));
        const cols = to.cells.map((i) => i % n);
        const r0 = Math.min(...rows);
        const c0 = Math.min(...cols);
        const h = Math.max(...rows) - r0 + 1;
        const w = Math.max(...cols) - c0 + 1;
        const local = new Set(to.cells.map((i) => (Math.floor(i / n) - r0) * w + ((i % n) - c0)));
        const d = tileShapePath(local, w, h);
        const scale = +(S / 100).toFixed(4);
        parts.push(`<g transform="translate(${c0 * S},${r0 * S}) scale(${scale})"><path d="${d}" fill="none" stroke="${stroke}" stroke-width="${+(tileStroke / scale).toFixed(2)}" stroke-linejoin="round"/></g>`);
      } else if (to.topLeftIdx !== undefined) {
        const r = Math.floor(to.topLeftIdx / n);
        const c = to.topLeftIdx % n;
        const inset = +(S * 0.1).toFixed(2);
        const rx = +(S * 0.12).toFixed(2);
        parts.push(`<rect x="${+(c * S + inset).toFixed(2)}" y="${+(r * S + inset).toFixed(2)}" width="${+(S * 1.8).toFixed(2)}" height="${+(S * 1.8).toFixed(2)}" rx="${rx}" fill="none" stroke="${stroke}" stroke-width="${tileStroke}"/>`);
      }
    }

    parts.push('</g></g>');
  }

  parts.push('</svg>\n');
  return parts.join('\n');
}

function summarizeHint(n, hint) {
  if (!hint) return '(no hint overlay)';
  const marks = (hint.marks || []).map((m) => `${cellName(m.idx, n)}:${m.color === HINT_COLOR.TARGET_STAR ? '★' : '·'}`);
  const hls = (hint.highlights || []).map((h) => `${cellName(h.idx, n)}`);
  return `rule=${hint.ruleKey || 'custom'} marks=[${marks.join(',')}] hl=${hls.length} desc="${hint.description || ''}"`;
}

function main() {
  const args = process.argv.slice(2);
  const dump = args.includes('--dump');
  const onlyArg = args.find((a) => a.startsWith('--only='));
  const only = onlyArg ? new Set(onlyArg.slice('--only='.length).split(',')) : null;

  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const bookCache = new Map();

  let count = 0;
  for (const spec of manifest) {
    if (only && !only.has(spec.id)) continue;
    const resolved = resolveDiagram(spec, bookCache);
    const svg = renderSvg(resolved);
    const outPath = path.join(OUT_DIR, `${spec.id}.svg`);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, svg, 'utf8');
    count++;
    if (dump) {
      console.log(`${spec.id.padEnd(42)} ${spec.book}#${String(spec.puzzle).padEnd(2)} -> ${summarizeHint(resolved.n, resolved.hint)}`);
    }
  }
  console.log(`Rendered ${count} SVG diagrams into images/`);
}

main();
