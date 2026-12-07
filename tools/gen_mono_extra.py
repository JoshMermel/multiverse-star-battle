#!/usr/bin/env python3
"""
gen_mono_extra.py

Generate single-board ("mono") square-free puzzles -- boards whose regions
contain no 2x2 same-region block AND that have exactly one valid star
placement -- using either square-free generator, in parallel:

    old    SquareFreeGenerator       strict tree growth (the original generator)
    debox  SquareFreeDeboxGenerator  flood-fill + repair of monochromatic 2x2 blocks

Both generators normally reject uniquely-solvable boards (Generator.MIN_SOLUTIONS
== 2, because multiverse puzzles want ambiguous boards), so MonoComparator would
never accept anything from them. This script subclasses each one to pass
min_solutions=1 to _make_result -- no shared code is touched.

Rows are written UNSCORED, named in the library's normalized-suffix form
`puzzle_<id>_<kind>` (suffix = which generator made it, so a recipe can mix
the two in a chosen proportion). Score with
    venv/bin/python gen_puzzles.py score --skip-dedup --input X --output Y
and append with append_to_pool.py.

Usage:
    venv/bin/python gen_mono_extra.py <old|debox> <count> <output.csv>
        [--n 8] [--stars 1] [--workers 8] [--minutes 30] [--seed 1] [--id-base 100000]
"""
import argparse
import csv
import os
import random
import sys
import time
from collections import Counter
from concurrent.futures import ProcessPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from mono_comparator import MonoComparator
from puzzle_deduper import PuzzleDeduper
from square_free_debox_generator import SquareFreeDeboxGenerator
from square_free_generator import SquareFreeGenerator


class _UniqueOK:
    """Mixin: let _make_result accept uniquely-solvable boards."""

    def _make_result(self, grid, solutions=None, stars_per_unit=None, min_solutions=None):
        return super()._make_result(grid, solutions=solutions, stars_per_unit=stars_per_unit,
                                    min_solutions=1)


class OldMono(_UniqueOK, SquareFreeGenerator):
    pass


class DeboxMono(_UniqueOK, SquareFreeDeboxGenerator):
    pass


KINDS = {"old": OldMono, "debox": DeboxMono}


def _worker(job):
    kind, n, stars, per_worker, minutes, seed = job
    random.seed(seed)
    rows = []
    comp = MonoComparator(KINDS[kind](n, stars_per_unit=stars), n, rows)
    deadline = time.time() + minutes * 60
    attempts = 0
    while len(rows) < per_worker and time.time() < deadline:
        comp._next_pair()
        attempts += 1
    return rows, attempts


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("kind", choices=sorted(KINDS))
    ap.add_argument("count", type=int)
    ap.add_argument("output")
    ap.add_argument("--n", type=int, default=8)
    ap.add_argument("--stars", type=int, default=1)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--minutes", type=float, default=30.0)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--id-base", type=int, default=100000)
    a = ap.parse_args()

    per = -(-a.count // a.workers)
    t0 = time.time()
    jobs = [(a.kind, a.n, a.stars, per, a.minutes, a.seed * 1000 + i) for i in range(a.workers)]
    with ProcessPoolExecutor(a.workers) as ex:
        results = list(ex.map(_worker, jobs))

    ded = PuzzleDeduper()
    out = []
    attempts = sum(r[1] for r in results)
    for rows, _ in results:
        for r in rows:
            if ded.is_duplicate([r["board_1"]], a.n):
                continue
            ded.register([r["board_1"]], a.n)
            out.append({"name": f"puzzle_{a.id_base + len(out)}_{a.kind}", "N": a.n,
                        "board_1": r["board_1"], "solution": r["solution"]})
    out = out[: a.count]
    with open(a.output, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["name", "N", "board_1", "solution"], lineterminator="\n")
        w.writeheader()
        w.writerows(out)
    print(f"{a.kind}: {len(out)} unique puzzles from {attempts} generation attempts "
          f"in {time.time() - t0:.0f}s -> {a.output}")


if __name__ == "__main__":
    main()
