#!/usr/bin/env python3
"""
gen_twin_extra.py

Generate extra 8x8 1-star "symmetric twin" puzzles (a symmetric board paired
with a transformed copy of itself -- SelfComparator over a SymmetricGenerator)
of a chosen KIND, to top up library/symmetry/symmetric_twin.csv.

Kinds and the generator config behind each (see symmetric_generator.py):
    translate  symmetry none,     translation vsplit / hsplit
    t180       symmetry rot_180,  translation vsplit / hsplit
    tmirror    symmetry mirror,   translation vsplit / hsplit
    180        symmetry rot_180,  no translation
    mirror     symmetry mirror,   no translation
    diag       symmetry diagonal, no translation

These configs were verified against the existing published book by
classifying every board's actual symmetry/tiling.

Rows are written named in the library's normalized-suffix convention,
`puzzle_<id>_<kind>_<transform>` (transform = the SelfComparator twin
transform, e.g. rot90, rot180, flip_diag), UNSCORED. Score them with
    venv/bin/python gen_puzzles.py score --skip-dedup --input X --output Y
and then append with append_to_pool.py (which dedupes against the pool).

Several worker processes run independently (distinct seeds, alternating
vsplit/hsplit) until the target count or time limit is reached.

Usage:
    venv/bin/python gen_twin_extra.py <kind> <count> <output.csv>
        [--workers 8] [--minutes 30] [--seed 1] [--id-base 500000]
        [--keep rot90,flip_diag]     # only keep these twin transforms
"""
import argparse
import csv
import os
import random
import sys
import time
from concurrent.futures import ProcessPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from puzzle_deduper import PuzzleDeduper
from self_comparator import SelfComparator
from symmetric_generator import SymmetricGenerator

N = 8
KINDS = {
    "translate": ("none", ["vsplit", "hsplit"]),
    "t180": ("rot_180", ["vsplit", "hsplit"]),
    "tmirror": ("mirror", ["vsplit", "hsplit"]),
    "180": ("rot_180", ["none"]),
    "mirror": ("mirror", ["none"]),
    "diag": ("diagonal", ["none"]),
}


def _worker(args):
    kind, per_worker, minutes, seed, widx, keep = args
    sym, translations = KINDS[kind]
    translation = translations[widx % len(translations)]
    random.seed(seed)
    rows = []
    gen = SymmetricGenerator(N, symmetry_type=sym, translation_type=translation, stars_per_unit=1)
    comp = SelfComparator(gen, N, rows)
    deadline = time.time() + minutes * 60
    attempts = 0
    while len(rows) < per_worker and time.time() < deadline:
        before = len(rows)
        comp._next_pair()
        attempts += 1
        if keep and len(rows) > before:
            t = rows[-1]["name"].split("_", 2)[2]
            if t not in keep:
                rows.pop()
    return rows, attempts


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("kind", choices=sorted(KINDS))
    ap.add_argument("count", type=int)
    ap.add_argument("output")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--minutes", type=float, default=30.0)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--id-base", type=int, default=500000)
    ap.add_argument("--keep", default="", help="comma-separated twin transforms to keep (default all)")
    a = ap.parse_args()
    keep = set(filter(None, a.keep.split(",")))
    per = -(-a.count // a.workers)
    t0 = time.time()
    jobs = [(a.kind, per, a.minutes, a.seed * 1000 + i, i, keep) for i in range(a.workers)]
    with ProcessPoolExecutor(a.workers) as ex:
        results = list(ex.map(_worker, jobs))

    # Merge, dedupe across workers (rotation/reflection aware), rename.
    ded = PuzzleDeduper()
    out = []
    attempts = sum(r[1] for r in results)
    for rows, _ in results:
        for r in rows:
            boards = [r[f"board_{i}"] for i in range(1, 3)]
            if ded.is_duplicate(boards, N):
                continue
            ded.register(boards, N)
            transform = r["name"].split("_", 2)[2]
            r = dict(r)
            r["name"] = f"puzzle_{a.id_base + len(out)}_{a.kind}_{transform}"
            out.append(r)
    out = out[: a.count]
    with open(a.output, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["name", "N", "board_1", "board_2", "solution"], lineterminator="\n")
        w.writeheader()
        w.writerows(out)
    from collections import Counter
    print(f"{a.kind}: {len(out)} puzzles from {attempts} generated boards in {time.time() - t0:.0f}s "
          f"-> {a.output}")
    print("twin transforms:", dict(Counter(r["name"].split("_", 3)[3] for r in out)))


if __name__ == "__main__":
    main()
