#!/usr/bin/env python3
"""
gen_allpairs.py --family mondrian|venn|equal8|equal9 [--requests N] [--fresh-seconds S] [--boards-from FILE ...] [--known FILE ...]
                [--minutes M] [--seed S] [--workers W] [--pool FILE] [--tiers Hard,Expert,Grandmaster] [--dry-run]

All-pairs generation for 8x8 one-star two-board families (`mondrian`: both boards tilings by rectangles; `venn`: boards made by
overlapping rectangles). Instead of the greedy 1:1 pool matching of gen_puzzles.py's `random_pair`, this:
  1. collects distinct boards (up to rotation/reflection): the boards already in --boards-from files (a pool, an archive .csv.gz), plus fresh
     ones from the family's generator (--requests draws for mondrian, --fresh-seconds per worker for venn), each with its solution set as a
     bit-vector over the 5242 non-touching 8-permutations;
  2. matches EVERY board against EVERY other in all 8 relative orientations with one matrix product -- every pair whose only common solution
     is unique is a puzzle. Pairs grow with the SQUARE of the board count: 54k mondrian boards -> 886k puzzles; 15k venn boards -> 14.7M;
  3. drops pairs already in the pool/--known files, shuffles the rest, and scores them with the current scorer in chunks for --minutes M
     (or all of them), keeping the --tiers; the kept rows are appended to the pool (append_to_pool.py skips rotation/reflection duplicates).

Measured 2026-10-11 (10 cores): scoring ~700 mondrian / ~1100 venn puzzles per second. Mondrian 150,000 requests: 54k boards in 75 s, matching 186 s,
886k puzzles scored in 1231 s -> 408 Expert + 143 Grandmaster. Venn: a 40,000-puzzle sample gave 0.045% Expert, 0.013% Grandmaster.
The mondrian board space saturates (48k requests -> 28k distinct boards, 150k -> 54k), so repeat runs need a new --seed. Memory is about
3 x (boards x 21 KB) plus the pair set (~1.5 GB for 15M pairs).

    venv/bin/python gen_allpairs.py --family mondrian --requests 150000 --seed 1000
    venv/bin/python gen_allpairs.py --family venn --boards-from library/playground/venn_scored.full-20261011.csv.gz \\
        --known library/playground/venn_scored.full-20261011.csv.gz --minutes 55
"""
import argparse
import csv
import gzip
import os
import random
import subprocess
import sys
import tempfile
import time
from collections import Counter
from concurrent.futures import ProcessPoolExecutor

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import mondrian_pairs as mp                      # noqa: E402
from board_utils import ALPHABET, canonical_relabel   # noqa: E402

PY = os.path.join(HERE, "venv", "bin", "python")
csv.field_size_limit(10**9)

POOLS = {"mondrian": "library/rectangles/modrian_scored.csv", "venn": "library/playground/venn_scored.csv",
         "equal8": "library/playground/puzzles8_equal.csv", "equal9": "library/playground/equal_area_2_star_scored.csv"}


def venn_worker(args):
    """fresh venn boards for `seconds`: (distinct canonical board -> solution indices)"""
    seed, seconds = args
    from venn_generator import VennGenerator

    class V(VennGenerator):
        def _make_result(self, grid, *a, **k):
            return grid

    random.seed(seed)
    g = V(8)
    out = {}
    t0 = time.time()
    while time.time() - t0 < seconds:
        grid = g._try_generate()
        if grid is None:
            continue
        cs = mp.canon("".join(ALPHABET[v] for v in grid))
        if cs in out:
            continue
        sol = mp.solutions_idx(grid)
        if len(sol) >= 2:
            out[cs] = np.array(sol, dtype=np.int32)
    return out


def equal_worker(args):
    """fresh 8x8 equal-area boards for `seconds` (VotingDistrictGenerator, one star): distinct canonical board -> solution indices"""
    seed, seconds = args
    from voting_district_generator import VotingDistrictGenerator

    class V(VotingDistrictGenerator):
        def _make_result(self, grid, *a, **k):
            return grid

    random.seed(seed)
    g = V(8)
    out = {}
    t0 = time.time()
    while time.time() - t0 < seconds:
        grid = g._try_generate()
        if grid is None:
            continue
        cs = mp.canon("".join(ALPHABET[v] for v in grid))
        if cs in out:
            continue
        sol = mp.solutions_idx(grid)
        if len(sol) >= 2:
            out[cs] = np.array(sol, dtype=np.int32)
    return out


def board_solutions9(b):
    import equal9_pairs as e9
    return b, e9.solutions2(e9.grid_of(b))


def main_equal9(a, pool, log, t0):
    """equal9: 9x9 two-star equal-area boards (sparse matching, see equal9_pairs.py)"""
    import equal9_pairs as e9
    W = a.workers
    known, mx = set(), 0
    for path in [pool] + a.known:
        for r in rows_of(path):
            known.add(frozenset((e9.canon(r["board_1"]), e9.canon(r["board_2"]))))
            if path == pool:
                try:
                    mx = max(mx, int(r["name"].split("_")[1]))
                except (IndexError, ValueError):
                    pass
    log(f"{len(known):,} known puzzles")
    boards = set()
    for path in a.boards_from:
        for r in rows_of(path):
            boards.add(e9.canon(r["board_1"]))
            boards.add(e9.canon(r["board_2"]))
    log(f"{len(boards):,} distinct boards")
    with ProcessPoolExecutor(W) as ex:
        sols = dict(ex.map(board_solutions9, sorted(boards), chunksize=200))
        keys = [k for k in sorted(sols) if len(sols[k]) >= 2]
        log(f"{len(keys):,} boards with >= 2 solutions; median {sorted(len(sols[k]) for k in keys)[len(keys) // 2]} solutions each; matching...")
        sols_list = [sols[k] for k in keys]
        pair_iter = e9.sample_pairs(sols_list, seed=a.seed, per_board=a.per_board)
        seen = set()
        for _ in zip(range(a.skip), pair_iter):
            pass

        def next_chunk(n):
            out = []
            for i, j, g in pair_iter:
                key = (min(i, j), max(i, j))
                if key in seen or frozenset((keys[i], keys[j])) in known:
                    continue
                seen.add(key)
                out.append((i, j, g))
                if len(out) >= n:
                    break
            return out

        deadline = t0 + a.minutes * 60 if a.minutes else None
        keep, tiers, scored = [], Counter(), 0
        CH = 3000
        while True:
            if deadline and time.time() > deadline:
                break
            chunk = next_chunk(CH)
            if not chunk:
                break
            res = [r for r in ex.map(e9.score_job, [(keys[i], keys[j], g) for i, j, g in chunk], chunksize=50) if r]
            scored += len(res)
            tiers.update(r[4] for r in res)
            keep.extend(r for r in res if r[4] in a.tiers.split(","))
            log(f"scored {scored:,}: {dict(tiers)}")
    return finish(a, pool, keep, mx, 9, log)


def finish(a, pool, keep, mx, n, log):
    if a.dry_run or not keep:
        return 0
    with tempfile.TemporaryDirectory() as td:
        new = os.path.join(td, "new.csv")
        with open(new, "w", newline="") as f:
            w = csv.writer(f, lineterminator="\n")
            w.writerow(["name", "N", "board_1", "board_2", "solution", "score", "tier", "is_solved"])
            for i, (b1, b2, sol, score, tier) in enumerate(keep):
                w.writerow([f"puzzle_{mx + 1 + i}", n, canonical_relabel(b1), canonical_relabel(b2), sol, score, tier, "True"])
        os.makedirs(os.path.join(HERE, "library", "_allpairs_output"), exist_ok=True)
        saved = os.path.join(HERE, "library", "_allpairs_output", f"{a.family}_{int(time.time())}.csv")
        subprocess.run(["cp", new, saved], check=True)
        log(f"saved {len(keep):,} kept rows to {saved}")
        subprocess.run([PY, os.path.join(HERE, "append_to_pool.py"), pool, new, "--tiers", a.tiers], check=True)
    return 0


def rows_of(path):
    opener = gzip.open if path.endswith(".gz") else open
    with opener(path, "rt", newline="") as f:
        yield from csv.DictReader(f)


def match_all(B, K):
    """unordered board pairs (i < j) with some relative orientation sharing exactly one solution"""
    found = set()
    for g in range(8):
        Bg = B[:, mp.TPERM[g]]
        for s in range(0, K, 2000):
            C = B[s:s + 2000] @ Bg.T
            ii, jj = np.nonzero(C == 1)
            for a, b in zip(ii + s, jj):
                if a != b:
                    found.add((min(a, b), max(a, b)))
    return found


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--family", choices=sorted(POOLS), required=True)
    ap.add_argument("--requests", type=int, default=0, help="mondrian: fresh board draws")
    ap.add_argument("--fresh-seconds", type=float, default=0, help="venn: seconds of fresh board generation per worker")
    ap.add_argument("--boards-from", action="append", default=[], help="csv / csv.gz whose board_1/board_2 are added to the board set")
    ap.add_argument("--known", action="append", default=[], help="csv / csv.gz of puzzles to skip (the pool is always included)")
    ap.add_argument("--minutes", type=float, default=0, help="score for this long (default: score every pair)")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--workers", type=int, default=9)
    ap.add_argument("--skip", type=int, default=0, help="equal9: skip the first N sampled pairs (resume a seeded sweep that stopped there)")
    ap.add_argument("--per-board", type=int, default=3, help="equal9: random partners sampled per board (the pair space is billions)")
    ap.add_argument("--pool", default=None)
    ap.add_argument("--tiers", default="Hard,Expert,Grandmaster")
    ap.add_argument("--cap", default="", help="score with rules up to this tier only (e.g. Expert): same scores for the puzzles it solves, far cheaper "
                                              "for families whose puzzles mostly need Grandmaster rules; stalled puzzles are discarded")
    ap.add_argument("--dry-run", action="store_true", help="count tiers but do not touch the pool")
    a = ap.parse_args()
    pool = a.pool or os.path.join(HERE, POOLS[a.family])
    W = a.workers
    t0 = time.time()
    if a.cap:
        os.environ["SB_CAP"] = a.cap

    def log(msg):
        print(f"[{time.time() - t0:5.0f}s] {msg}", flush=True)

    if a.family == "equal9":
        return main_equal9(a, pool, log, t0)

    known, mx = set(), 0
    for path in [pool] + a.known:
        for r in rows_of(path):
            known.add(frozenset((mp.canon(r["board_1"]), mp.canon(r["board_2"]))))
            if path == pool:
                try:
                    mx = max(mx, int(r["name"].split("_")[1]))
                except (IndexError, ValueError):
                    pass
    log(f"{len(known):,} known puzzles")

    boards = {}
    for path in a.boards_from:
        for r in rows_of(path):
            for b in (r["board_1"], r["board_2"]):
                c = mp.canon(b)
                if c not in boards:
                    boards[c] = np.array(mp.solutions_idx(mp.grid_of(c)), dtype=np.int32)
    boards = {k: v for k, v in boards.items() if len(v) >= 2}
    if a.boards_from:
        log(f"{len(boards):,} boards from {len(a.boards_from)} file(s)")

    with ProcessPoolExecutor(W) as ex:
        if a.family == "mondrian" and a.requests:
            for p in ex.map(mp.worker, [(a.seed + i, a.requests // W, {}) for i in range(W)]):
                boards.update(p)
        elif a.family == "venn" and a.fresh_seconds:
            for p in ex.map(venn_worker, [(a.seed + i, a.fresh_seconds) for i in range(W)]):
                boards.update(p)
        elif a.family == "equal8" and a.fresh_seconds:
            for p in ex.map(equal_worker, [(a.seed + i, a.fresh_seconds) for i in range(W)]):
                boards.update(p)
        keys = list(boards)
        K = len(keys)
        log(f"{K:,} distinct boards")

        B = np.zeros((K, mp.U), dtype=np.float32)
        for i, k in enumerate(keys):
            B[i, boards[k]] = 1
        found = match_all(B, K)
        del B
        pairs = [(i, j) for i, j in found if frozenset((keys[i], keys[j])) not in known]
        del found
        random.Random(a.seed).shuffle(pairs)
        log(f"{len(pairs):,} new board pairs with a unique common solution")

        deadline = t0 + a.minutes * 60 if a.minutes else None
        keep, tiers, scored = [], Counter(), 0
        CH = 100000
        for s in range(0, len(pairs), CH):
            if deadline and time.time() > deadline:
                break
            res = [r for r in ex.map(mp.score_job, [(keys[i], keys[j]) for i, j in pairs[s:s + CH]], chunksize=200) if r]
            scored += len(res)
            tiers.update(r[4] for r in res)
            keep.extend(r for r in res if r[4] in a.tiers.split(","))
            log(f"scored {scored:,} of {len(pairs):,}: {dict(tiers)}")

    return finish(a, pool, keep, mx, 8, log)


if __name__ == "__main__":
    sys.exit(main())
