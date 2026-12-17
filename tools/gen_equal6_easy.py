#!/usr/bin/env python3
"""
gen_equal6_easy.py -- harvest additional Medium and Hard 6x6_equal_area (1-star) puzzles
(without 1x6 straight-strip regions) by pairing high-`sees_too_much` strip-free boards
already present in `tools/library/playground/puzzles6_equal.csv`.

Every emitted puzzle is verified:
  - 6 contiguous regions of exact size 6 on both boards, zero 1x6 straight strips
  - Swastika-free on both boards
  - Unique 1-star solution verified
  - Full CompositeScorer(..., raise_on_error=True) verification
  - Deduplicated mod D4 + board-swap against puzzles6_equal.csv and earlier outputs
  - At most --max-board-uses (default 2) emitted puzzles per canonical board

Usage:
    tools/venv/bin/python tools/gen_equal6_easy.py --workers 8
"""
import argparse
import csv
import multiprocessing as mp
import os
import random
import sys
import time
from collections import Counter

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from board_utils import ALPHABET  # noqa: E402
from filter import board_contains_swastika  # noqa: E402
from puzzle_deduper import PuzzleDeduper  # noqa: E402
from scorer import CompositeScorer, StarBattlePuzzle  # noqa: E402

N = 6
POOL_DEFAULT = os.path.join(HERE, "library", "playground", "puzzles6_equal.csv")
OUT_DEFAULT = os.path.join(HERE, "library", "playground", "equal_area_6x6_easy.csv")
HEADER = ["name", "N", "board_1", "board_2", "solution", "score", "tier", "is_solved"]

GRID_ADJ = [[] for _ in range(N * N)]
SEES_MASK = [0] * (N * N)
for _r in range(N):
    for _c in range(N):
        _i = _r * N + _c
        _m = 0
        for _r2 in range(N):
            for _c2 in range(N):
                if _r2 == _r or _c2 == _c or (abs(_r2 - _r) <= 1 and abs(_c2 - _c) <= 1):
                    _m |= 1 << (_r2 * N + _c2)
        SEES_MASK[_i] = _m
        for _dr, _dc in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            _nr, _nc = _r + _dr, _c + _dc
            if 0 <= _nr < N and 0 <= _nc < N:
                GRID_ADJ[_i].append(_nr * N + _nc)


def _tf(g, r, c):
    for _ in range(g & 3):
        r, c = c, N - 1 - r
    if g & 4:
        c = N - 1 - c
    return r, c


CELL_MAP = [[(lambda rc: rc[0] * N + rc[1])(_tf(g, i // N, i % N)) for i in range(N * N)] for g in range(8)]
INV = [
    next(h for h in range(8) if all(CELL_MAP[h][CELL_MAP[g][c]] == c for c in range(N * N)))
    for g in range(8)
]


def transform_board(b, g):
    cells = [None] * (N * N)
    for i, ch in enumerate(b):
        cells[CELL_MAP[g][i]] = ch
    return "".join(cells)


def transform_sol(sol, g):
    return tuple(sorted(CELL_MAP[g][c] for c in sol))


def relabel(b):
    m = {}
    return "".join(m.setdefault(ch, ALPHABET[len(m)]) for ch in b)


def canon_board(b):
    return min(relabel(transform_board(b, g)) for g in range(8))


def grid_of(b):
    return [ALPHABET.index(ch) for ch in b]


def has_1x6_board(board_str):
    regs = {}
    for i, ch in enumerate(board_str):
        regs.setdefault(ch, []).append(i)
    return any(len({i // N for i in cs}) == 1 or len({i % N for i in cs}) == 1 for cs in regs.values())


def verify_equal_contiguous_no_strip(board_str):
    if len(board_str) != N * N:
        return False
    regs = {}
    for i, ch in enumerate(board_str):
        regs.setdefault(ch, set()).add(i)
    if len(regs) != N:
        return False
    for cells in regs.values():
        if len(cells) != N or len({i // N for i in cells}) == 1 or len({i % N for i in cells}) == 1:
            return False
        start = next(iter(cells))
        seen = {start}
        stack = [start]
        while stack:
            u = stack.pop()
            for nb in GRID_ADJ[u]:
                if nb in cells and nb not in seen:
                    seen.add(nb)
                    stack.append(nb)
        if len(seen) != N:
            return False
    return True


def count_sees_dots(b):
    rmasks = [0] * N
    for i, ch in enumerate(b):
        rmasks[ALPHABET.index(ch)] |= 1 << i
    dots = 0
    for r in range(N):
        rm = rmasks[r]
        for x in range(N * N):
            if ((rm >> x) & 1) == 0 and (rm & ~SEES_MASK[x]) == 0:
                dots |= 1 << x
    return dots.bit_count()


def solutions1(grid):
    out, cur = [], []

    def rec(r, col_used, reg_used, prev_c):
        if r == N:
            out.append(tuple(cur))
            return
        for c in range(N):
            if col_used[c] or (prev_c is not None and abs(c - prev_c) <= 1):
                continue
            reg = grid[r * N + c]
            if reg_used[reg]:
                continue
            col_used[c] = True
            reg_used[reg] = True
            cur.append(r * N + c)
            rec(r + 1, col_used, reg_used, c)
            cur.pop()
            col_used[c] = False
            reg_used[reg] = False

    rec(0, [False] * N, [False] * N, None)
    return out


def sol_string(sol):
    s = set(sol)
    return "".join("x" if i in s else "." for i in range(N * N))


def sample_d4_pairs(sols_by_board, seed=0, per_board=40):
    rng = random.Random(seed)
    ids = {}
    base = []
    for sols in sols_by_board:
        base.append(np.fromiter((ids.setdefault(s, len(ids)) for s in sols), dtype=np.int64, count=len(sols)))
    owners = np.concatenate([np.full(len(a), i, dtype=np.int32) for i, a in enumerate(base)])
    allids = np.concatenate(base)
    order = np.argsort(allids, kind="stable")
    sid, own = allids[order], owners[order]
    starts = np.searchsorted(sid, np.arange(len(ids) + 1))

    visit = list(range(len(sols_by_board)))
    rng.shuffle(visit)
    for i in visit:
        sols = sols_by_board[i]
        partners = {}
        for g in range(8):
            hits = []
            for s in sols:
                t = ids.get(transform_sol(s, g))
                if t is not None:
                    hits.append(own[starts[t]:starts[t + 1]])
            if hits:
                allh = np.concatenate(hits)
                u, c = np.unique(allh, return_counts=True)
                for j in u[c == 1]:
                    if j != i:
                        partners.setdefault(int(j), INV[g])
        if partners:
            for j in rng.sample(sorted(partners), min(per_board, len(partners))):
                yield i, j, partners[j]


_SC_HARD = None
_SC_FULL = None


def _init_worker():
    global _SC_HARD, _SC_FULL
    _SC_HARD = CompositeScorer()
    _SC_HARD.rules_1star = [r for r in _SC_HARD.rules_1star if r[2] in ("Beginner", "Medium", "Hard")]
    _SC_FULL = CompositeScorer()


def _score_pair_worker(args):
    i, j, b1, b2, sol_str = args
    p = StarBattlePuzzle(N, [b1, b2], sol_str, "p", stars_per_unit=1)
    ok, _, _ = _SC_HARD.solve(p)
    if not ok:
        return None
    pf = StarBattlePuzzle(N, [b1, b2], sol_str, "p", stars_per_unit=1)
    ok, score, tier = _SC_FULL.solve(pf, raise_on_error=True)
    if ok and tier in ("Beginner", "Medium", "Hard"):
        return (i, j, b1, b2, sol_str, score, tier)
    return None


def main():
    ap = argparse.ArgumentParser(description="Harvest extra Medium & Hard 6x6_equal_area puzzles (no 1x6 strips).")
    ap.add_argument("--pool", default=POOL_DEFAULT)
    ap.add_argument("--out", default=OUT_DEFAULT)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--seed", type=int, default=20261209)
    ap.add_argument("--min-dots", type=int, default=2, help="Min move-1 sees_too_much dots per board")
    ap.add_argument("--per-board", type=int, default=35)
    ap.add_argument("--max-board-uses", type=int, default=2)
    ap.add_argument("--need-med-inband", type=int, default=200, help="Additional Mediums inside [55..150]")
    ap.add_argument("--need-hard-inband", type=int, default=320, help="Additional Hards inside [115..225]")
    args = ap.parse_args()

    t0 = time.time()
    rng = random.Random(args.seed)
    print(f"[init] Loading pool {args.pool} ...", flush=True)
    ded = PuzzleDeduper()
    seen_canon = set()
    cand_boards = []
    cand_canons = []
    cand_sols = []
    dot_hist = Counter()

    with open(args.pool, newline="") as f:
        for r in csv.DictReader(f):
            b1, b2 = r["board_1"], r["board_2"]
            ded.register([b1, b2], N)
            for b in (b1, b2):
                cb = canon_board(b)
                if cb in seen_canon:
                    continue
                seen_canon.add(cb)
                if has_1x6_board(b) or board_contains_swastika(b, N):
                    continue
                nd = count_sees_dots(b)
                if nd < args.min_dots:
                    continue
                if not verify_equal_contiguous_no_strip(b):
                    continue
                sols = solutions1(grid_of(b))
                if not (2 <= len(sols) <= 80):
                    continue
                cand_boards.append(b)
                cand_canons.append(cb)
                cand_sols.append(sols)
                dot_hist[nd] += 1

    print(
        f"[init] Kept {len(cand_boards):,} unique strip-free boards (>= {args.min_dots} dots) in {time.time() - t0:.1f}s "
        f"(dots={dict(sorted(dot_hist.items()))})",
        flush=True,
    )

    t1 = time.time()
    sol_sets = [set(s) for s in cand_sols]
    pair_inputs = []
    seen_ij = set()
    for i, j, gp in sample_d4_pairs(cand_sols, seed=args.seed, per_board=args.per_board):
        key = (min(i, j), max(i, j))
        if key in seen_ij:
            continue
        seen_ij.add(key)
        bi = cand_boards[i]
        bj2 = transform_board(cand_boards[j], gp)
        common = sol_sets[i] & {transform_sol(t, gp) for t in cand_sols[j]}
        if len(common) != 1:
            continue
        pair_inputs.append((i, j, relabel(bi), relabel(bj2), sol_string(next(iter(common)))))
    rng.shuffle(pair_inputs)
    print(f"[pair] Built {len(pair_inputs):,} unique-solution D4 pairs in {time.time() - t1:.1f}s; scoring ...", flush=True)

    emitted = []
    by_tier = Counter()
    inband = Counter()
    board_uses = Counter()

    def is_inband(t, sc):
        if t == "Medium":
            return 55 <= sc <= 150
        if t == "Hard":
            return 115 <= sc <= 225
        return False

    t2 = time.time()
    scored = 0
    with mp.Pool(processes=args.workers, initializer=_init_worker) as pool:
        for off in range(0, len(pair_inputs), 4000):
            if inband["Medium"] >= args.need_med_inband and inband["Hard"] >= args.need_hard_inband:
                break
            batch = [
                p for p in pair_inputs[off:off + 4000]
                if board_uses[cand_canons[p[0]]] < args.max_board_uses
                and board_uses[cand_canons[p[1]]] < args.max_board_uses
            ]
            if not batch:
                continue
            for res in pool.imap_unordered(_score_pair_worker, batch, chunksize=32):
                scored += 1
                if res is None:
                    continue
                i, j, b1, b2, sol_str, score, tier = res
                ci, cj = cand_canons[i], cand_canons[j]
                if board_uses[ci] >= args.max_board_uses or board_uses[cj] >= args.max_board_uses:
                    continue
                if tier == "Medium" and inband["Medium"] >= args.need_med_inband + 40:
                    continue
                if tier == "Hard" and inband["Hard"] >= args.need_hard_inband + 40:
                    continue
                if ded.is_duplicate([b1, b2], N):
                    continue
                ded.register([b1, b2], N)
                board_uses[ci] += 1
                board_uses[cj] += 1
                emitted.append((b1, b2, sol_str, score, tier))
                by_tier[tier] += 1
                if is_inband(tier, score):
                    inband[tier] += 1
            print(
                f"[score] scored {scored:,}/{len(pair_inputs):,} ({time.time() - t2:.1f}s) | "
                f"Med={by_tier['Medium']} (inband {inband['Medium']}/{args.need_med_inband}) | "
                f"Hard={by_tier['Hard']} (inband {inband['Hard']}/{args.need_hard_inband})",
                flush=True,
            )

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=HEADER, lineterminator="\n")
        w.writeheader()
        for idx, (b1, b2, sol_str, score, tier) in enumerate(emitted, 1):
            w.writerow({
                "name": f"puzzle_eq6easy_{idx}",
                "N": N,
                "board_1": b1,
                "board_2": b2,
                "solution": sol_str,
                "score": score,
                "tier": tier,
                "is_solved": "True",
            })

    print(f"\n[done] Wrote {len(emitted):,} verified puzzles to {args.out} in {time.time() - t0:.1f}s", flush=True)
    print(f"  Distinct canonical boards: {len(board_uses):,} / {len(emitted)*2:,} slots (max uses/board={max(board_uses.values()) if board_uses else 0})")
    for t in ("Beginner", "Medium", "Hard"):
        sc = sorted(x[3] for x in emitted if x[4] == t)
        if sc:
            n = len(sc)
            print(f"  {t:10s}: n={n:4d} (inband={inband[t]:4d}) | min={sc[0]:3d} p25={sc[n//4]:3d} med={sc[n//2]:3d} p75={sc[3*n//4]:3d} max={sc[-1]:3d}")


if __name__ == "__main__":
    main()
