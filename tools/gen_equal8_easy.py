#!/usr/bin/env python3
"""
gen_equal8_easy.py -- generate a diverse corpus of Medium and Hard 8x8_equal_area (1-star)
puzzles without 1x8 straight-strip regions.

How it works:
  1. Single-board bitmask ReCom shaping (parallelized across --workers):
     Takes strip-free 8x8 equal-area boards from puzzles8_equal.csv and applies equal-area
     ReCom moves (banning 1x8 strips) until the board reaches 3 or 4 move-1 `sees_too_much`
     dots, is swastika-free, and has 2..400 1-star solutions.
  2. Inverted-index D4 pairing + Hard-capped scoring:
     Indexes all shaped boards' 1-star solutions (across all 8 D4 orientations of board_2),
     samples unique-solution pairs, scores capped at Hard, and verifies hits with full
     CompositeScorer(..., raise_on_error=True).
  3. Strict variety & integrity guardrails:
     - Zero 1x8 straight strips, 8 contiguous regions of exact size 8 on both boards
     - Zero swastikas on both boards
     - Unique 1-star solution verified
     - Deduplicated mod D4 + board-swap against puzzles8_equal.csv and earlier outputs
     - At most --max-board-uses (default 2) emitted puzzles per individual shaped board

Usage:
    tools/venv/bin/python tools/gen_equal8_easy.py --workers 8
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
from voting_district_generator import VotingDistrictGenerator  # noqa: E402

N = 8
POOL_DEFAULT = os.path.join(HERE, "library", "playground", "puzzles8_equal.csv")
OUT_DEFAULT = os.path.join(HERE, "library", "playground", "equal_area_1_star_easy.csv")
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


def g2s(g):
    return relabel("".join(ALPHABET[x] for x in g))


def is_strip_cells(cells):
    return len({i // N for i in cells}) == 1 or len({i % N for i in cells}) == 1


def has_1x8_board(board_str):
    regs = {}
    for i, ch in enumerate(board_str):
        regs.setdefault(ch, []).append(i)
    return any(is_strip_cells(cs) for cs in regs.values())


def verify_equal_contiguous_no_strip(board_str):
    if len(board_str) != N * N:
        return False
    regs = {}
    for i, ch in enumerate(board_str):
        regs.setdefault(ch, set()).add(i)
    if len(regs) != N:
        return False
    for cells in regs.values():
        if len(cells) != N or is_strip_cells(cells):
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


def board_sees_score(g):
    """Returns (distinct_sees_dots, sees_regions, neg_min_miss_sum) using bitmasks."""
    rmasks = [0] * N
    for i, r in enumerate(g):
        rmasks[r] |= 1 << i
    dots = 0
    z_regs = 0
    tot = 0
    for r in range(N):
        rm = rmasks[r]
        best = N
        hit = False
        for x in range(N * N):
            if (rm >> x) & 1:
                continue
            miss = (rm & ~SEES_MASK[x]).bit_count()
            if miss == 0:
                dots |= 1 << x
                hit = True
                best = 0
            elif miss < best:
                best = miss
        if hit:
            z_regs += 1
        tot -= best
    return (dots.bit_count(), z_regs, tot)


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


def subtree_cells(tree_adj, child, parent):
    part = {child}
    stack = [child]
    while stack:
        u = stack.pop()
        for nb in tree_adj[u]:
            if nb != parent and nb not in part:
                part.add(nb)
                stack.append(nb)
    return part


def recom_single(gen, grid, rng):
    regs = [set() for _ in range(N)]
    for i, r in enumerate(grid):
        regs[r].add(i)
    adj_pairs = list({
        (min(grid[i], grid[j]), max(grid[i], grid[j]))
        for i in range(N * N) for j in GRID_ADJ[i] if grid[i] != grid[j]
    })
    rng.shuffle(adj_pairs)
    for r1, r2 in adj_pairs[:6]:
        blob = regs[r1] | regs[r2]
        blob_list = list(blob)
        blob_adj = {u: [nb for nb in GRID_ADJ[u] if nb in blob] for u in blob}
        for _ in range(3):
            tree = gen._random_spanning_tree(blob_list, blob_adj)
            cuts = gen._find_balance_edges(tree, blob)
            if not cuts:
                continue
            rng.shuffle(cuts)
            for child, parent in cuts:
                part_a = subtree_cells(tree, child, parent)
                if part_a == regs[r1] or part_a == regs[r2]:
                    continue
                part_b = blob - part_a
                if is_strip_cells(part_a) or is_strip_cells(part_b):
                    continue
                ng = list(grid)
                for u in part_a:
                    ng[u] = r1
                for u in part_b:
                    ng[u] = r2
                return ng
    return None


# ── Worker globals & functions ───────────────────────────────────────────────

_GEN = None
_SC_HARD = None
_SC_FULL = None


def _init_worker():
    global _GEN, _SC_HARD, _SC_FULL
    _GEN = VotingDistrictGenerator(N)
    _SC_HARD = CompositeScorer()
    _SC_HARD.rules_1star = [r for r in _SC_HARD.rules_1star if r[2] in ("Beginner", "Medium", "Hard")]
    _SC_FULL = CompositeScorer()


def _shape_board_worker(args):
    b0, seed_i, target_dots = args
    rng = random.Random(seed_i)
    random.seed(seed_i ^ 0x3C3C5A5A)
    g = grid_of(b0)
    cur = board_sees_score(g)
    for _ in range(180):
        cand = recom_single(_GEN, g, rng)
        if cand is None:
            continue
        nk = board_sees_score(cand)
        if nk > cur or (nk == cur and rng.random() < 0.35):
            g, cur = cand, nk
            if cur[0] >= target_dots:
                break
    if cur[0] < target_dots:
        return None
    b = g2s(g)
    if board_contains_swastika(b, N) or not verify_equal_contiguous_no_strip(b):
        return None
    sols = solutions1(g)
    if not (2 <= len(sols) <= 450):
        return None
    return (b, cur[0], sols)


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


def sample_d4_pairs(sols_by_board, seed=0, per_board=40):
    """Inverted-index D4 pair sampler (mirrors equal9_pairs.sample_pairs for 8x8 1-star)."""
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


def save_rows(out_path, records):
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=HEADER, lineterminator="\n")
        w.writeheader()
        for idx, (b1, b2, sol_str, score, tier) in enumerate(records, 1):
            w.writerow({
                "name": f"puzzle_eq8easy_{idx}",
                "N": N,
                "board_1": b1,
                "board_2": b2,
                "solution": sol_str,
                "score": score,
                "tier": tier,
                "is_solved": "True",
            })


def main():
    ap = argparse.ArgumentParser(description="Harvest Medium & Hard 8x8_equal_area puzzles (no 1x8 strips).")
    ap.add_argument("--pool", default=POOL_DEFAULT)
    ap.add_argument("--out", default=OUT_DEFAULT)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--seed", type=int, default=20261209)
    ap.add_argument("--rounds", type=int, default=8, help="Max shaping+pairing rounds before stopping")
    ap.add_argument("--shape-attempts-4", type=int, default=12000, help="Seeds/round to shape to >=4 sees_too_much dots")
    ap.add_argument("--shape-attempts-3", type=int, default=4500, help="Seeds/round to shape to >=3 sees_too_much dots")
    ap.add_argument("--per-board", type=int, default=80, help="Unique-solution D4 pairs sampled per shaped board")
    ap.add_argument("--max-board-uses", type=int, default=2, help="Max emitted puzzles sharing any canonical board")
    ap.add_argument("--target-med-inband", type=int, default=450, help="Target Mediums inside [40..190]")
    ap.add_argument("--target-hard-inband", type=int, default=450, help="Target Hards inside [125..275]")
    ap.add_argument("--resume", action="store_true", help="Load existing --out rows and continue")
    args = ap.parse_args()

    t0 = time.time()
    print(f"[init] Loading pool {args.pool} ...", flush=True)
    ded = PuzzleDeduper()
    all_boards = set()
    pool_tiers = Counter()
    with open(args.pool, newline="") as f:
        for r in csv.DictReader(f):
            b1, b2 = r["board_1"], r["board_2"]
            ded.register([b1, b2], N)
            if not has_1x8_board(b1):
                all_boards.add(b1)
            if not has_1x8_board(b2):
                all_boards.add(b2)
            pool_tiers[r["tier"]] += 1
    all_boards = sorted(all_boards)
    print(f"[init] Pool tiers: {dict(pool_tiers)} | distinct strip-free boards: {len(all_boards):,}", flush=True)

    emitted = []
    by_tier = Counter()
    inband = Counter()
    global_board_uses = Counter()  # keyed by canon_board(b)
    seen_shaped_canon = set()

    def is_inband(tier, sc):
        if tier == "Medium":
            return 40 <= sc <= 190
        if tier == "Hard":
            return 125 <= sc <= 275
        return False

    if args.resume and os.path.exists(args.out):
        with open(args.out, newline="") as f:
            for r in csv.DictReader(f):
                b1, b2, sol_str, sc, t = r["board_1"], r["board_2"], r["solution"], int(r["score"]), r["tier"]
                if ded.is_duplicate([b1, b2], N):
                    continue
                ded.register([b1, b2], N)
                c1, c2 = canon_board(b1), canon_board(b2)
                global_board_uses[c1] += 1
                global_board_uses[c2] += 1
                seen_shaped_canon.add(c1)
                seen_shaped_canon.add(c2)
                emitted.append((b1, b2, sol_str, sc, t))
                by_tier[t] += 1
                if is_inband(t, sc):
                    inband[t] += 1
        print(
            f"[resume] Loaded {len(emitted):,} rows from {args.out} | "
            f"Med={by_tier['Medium']} (inband={inband['Medium']}/{args.target_med_inband}) | "
            f"Hard={by_tier['Hard']} (inband={inband['Hard']}/{args.target_hard_inband})",
            flush=True,
        )

    with mp.Pool(processes=args.workers, initializer=_init_worker) as pool:
        for rnd in range(1, args.rounds + 1):
            if inband["Medium"] >= args.target_med_inband and inband["Hard"] >= args.target_hard_inband:
                break
            rseed = args.seed + rnd * 1000003
            rng = random.Random(rseed)

            # ── Step 1: Shape single boards ──────────────────────────────────
            t1 = time.time()
            n4 = min(args.shape_attempts_4, len(all_boards))
            n3 = min(args.shape_attempts_3, len(all_boards) - n4)
            chosen = rng.sample(all_boards, n4 + n3)
            shape_jobs = (
                [(b, rseed + i, 4) for i, b in enumerate(chosen[:n4])]
                + [(b, rseed + 500000 + i, 3) for i, b in enumerate(chosen[n4:])]
            )
            print(
                f"\n[round {rnd}] Shaping {len(shape_jobs):,} boards ({n4:,} @ >=4 dots, {n3:,} @ >=3 dots) ...",
                flush=True,
            )
            shaped_boards = []
            shaped_canons = []
            shaped_sols = []
            shaped_dots = Counter()
            for res in pool.imap_unordered(_shape_board_worker, shape_jobs, chunksize=16):
                if res is None:
                    continue
                b, nd, sols = res
                cb = canon_board(b)
                if cb in seen_shaped_canon:
                    continue
                seen_shaped_canon.add(cb)
                shaped_boards.append(b)
                shaped_canons.append(cb)
                shaped_sols.append(sols)
                shaped_dots[nd] += 1
            print(
                f"[round {rnd}] Produced {len(shaped_boards):,} fresh unique shaped boards in {time.time() - t1:.1f}s "
                f"(dots={dict(sorted(shaped_dots.items()))})",
                flush=True,
            )

            # ── Step 2: Inverted-index D4 unique-solution pairing ────────────
            t2 = time.time()
            sol_sets = [set(s) for s in shaped_sols]
            pair_inputs = []
            seen_ij = set()
            for i, j, gp in sample_d4_pairs(shaped_sols, seed=rseed, per_board=args.per_board):
                key = (min(i, j), max(i, j))
                if key in seen_ij:
                    continue
                seen_ij.add(key)
                bi = shaped_boards[i]
                bj2 = transform_board(shaped_boards[j], gp)
                common = sol_sets[i] & {transform_sol(t, gp) for t in shaped_sols[j]}
                if len(common) != 1:
                    continue
                pair_inputs.append((i, j, relabel(bi), relabel(bj2), sol_string(next(iter(common)))))
            rng.shuffle(pair_inputs)
            print(
                f"[round {rnd}] Built {len(pair_inputs):,} unique-solution D4 pairs in {time.time() - t2:.1f}s; scoring ...",
                flush=True,
            )

            # ── Step 3: Hard-capped scoring in batches with board-use cap ────
            t3 = time.time()
            scored = 0
            for off in range(0, len(pair_inputs), 4000):
                if inband["Medium"] >= args.target_med_inband and inband["Hard"] >= args.target_hard_inband:
                    break
                batch = [
                    p for p in pair_inputs[off:off + 4000]
                    if global_board_uses[shaped_canons[p[0]]] < args.max_board_uses
                    and global_board_uses[shaped_canons[p[1]]] < args.max_board_uses
                ]
                if not batch:
                    continue
                for res in pool.imap_unordered(_score_pair_worker, batch, chunksize=32):
                    scored += 1
                    if res is None:
                        continue
                    i, j, b1, b2, sol_str, score, tier = res
                    ci, cj = shaped_canons[i], shaped_canons[j]
                    if global_board_uses[ci] >= args.max_board_uses or global_board_uses[cj] >= args.max_board_uses:
                        continue
                    # Once Medium target is well satisfied, stop spending board-uses on extra Mediums
                    if tier == "Medium" and inband["Medium"] >= args.target_med_inband + 50:
                        continue
                    if tier == "Hard" and inband["Hard"] >= args.target_hard_inband + 50:
                        continue
                    if ded.is_duplicate([b1, b2], N):
                        continue
                    ded.register([b1, b2], N)
                    global_board_uses[ci] += 1
                    global_board_uses[cj] += 1
                    emitted.append((b1, b2, sol_str, score, tier))
                    by_tier[tier] += 1
                    if is_inband(tier, score):
                        inband[tier] += 1
                save_rows(args.out, emitted)
                if (off // 4000) % 5 == 4 or (inband["Medium"] >= args.target_med_inband and inband["Hard"] >= args.target_hard_inband):
                    print(
                        f"[round {rnd}] scored {scored:,}/{len(pair_inputs):,} ({time.time() - t3:.1f}s) | "
                        f"Med={by_tier['Medium']} (inband {inband['Medium']}/{args.target_med_inband}) | "
                        f"Hard={by_tier['Hard']} (inband {inband['Hard']}/{args.target_hard_inband}) | "
                        f"boards={len(global_board_uses)}",
                        flush=True,
                    )
            print(
                f"[round {rnd} done] elapsed={time.time() - t0:.1f}s | "
                f"Med={by_tier['Medium']} (inband {inband['Medium']}/{args.target_med_inband}) | "
                f"Hard={by_tier['Hard']} (inband {inband['Hard']}/{args.target_hard_inband})",
                flush=True,
            )

    save_rows(args.out, emitted)
    print(f"\n[done] Wrote {len(emitted):,} verified puzzles to {args.out} in {time.time() - t0:.1f}s", flush=True)
    print(
        f"  Distinct canonical boards across {len(emitted)*2:,} board slots: {len(global_board_uses):,} "
        f"(max uses/board={max(global_board_uses.values()) if global_board_uses else 0})"
    )
    for t in ("Beginner", "Medium", "Hard"):
        sc = sorted(x[3] for x in emitted if x[4] == t)
        if sc:
            n = len(sc)
            print(
                f"  {t:10s}: n={n:4d} (inband={inband[t]:4d}) | min={sc[0]:3d} p10={sc[n//10]:3d} p25={sc[n//4]:3d} "
                f"med={sc[n//2]:3d} p75={sc[3*n//4]:3d} p90={sc[9*n//10]:3d} max={sc[-1]:3d}"
            )
        else:
            print(f"  {t:10s}: n=   0")


if __name__ == "__main__":
    main()
