#!/usr/bin/env python3
"""
append_to_pool.py

Append freshly generated + scored puzzles to a library pool CSV, skipping any
that duplicate a puzzle already in the pool (same puzzle under any
rotation/reflection/relabeling -- the same canonical fingerprint
PuzzleDeduper uses) or earlier in the new file.

The new file must have exactly the pool's columns (typically produced by
    venv/bin/python gen_puzzles.py score --skip-dedup --input new.csv --output new_scored.csv
). Rows are appended at the end of the pool; names are kept as given (use the
library's normalized `puzzle_<id>_<suffix>` convention).

Usage:
    venv/bin/python append_to_pool.py <pool.csv> <new_scored.csv> [<new_scored2.csv> ...] [--tiers Hard,Expert,Grandmaster,UNSOLVED]

--tiers: only append puzzles of those tiers. Generators mostly emit easy puzzles (e.g. 90%+ Beginner), which bloat a pool for nothing
when the book is short of a harder tier -- so top-ups should normally pass the tiers they actually need.
"""
import csv
import os
import sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from board_utils import board_columns
from puzzle_deduper import PuzzleDeduper

csv.field_size_limit(10**9)


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    args = sys.argv[1:]
    want_tiers = None
    if "--tiers" in args:
        j = args.index("--tiers")
        want_tiers = set(args[j + 1].split(","))
        args = args[:j] + args[j + 2:]
    pool_path, new_paths = args[0], args[1:]
    with open(pool_path, newline="") as f:
        rd = csv.DictReader(f)
        header = rd.fieldnames
        cols = board_columns(header)
        ded = PuzzleDeduper()
        n_pool = 0
        for r in rd:
            ded.register([r[c] for c in cols], int(r["N"]))
            n_pool += 1
    print(f"pool {pool_path}: {n_pool:,} rows")

    added, skipped, tiers = [], 0, Counter()
    for p in new_paths:
        with open(p, newline="") as f:
            rd = csv.DictReader(f)
            if rd.fieldnames != header:
                print(f"ERROR: {p} columns {rd.fieldnames} != pool columns {header}")
                return 1
            for r in rd:
                if want_tiers and r["tier"] not in want_tiers:
                    continue
                boards = [r[c] for c in cols]
                n = int(r["N"])
                if ded.is_duplicate(boards, n):
                    skipped += 1
                    continue
                ded.register(boards, n)
                added.append(r)
                tiers[r["tier"]] += 1

    with open(pool_path, "rb") as f:
        f.seek(0, 2)
        size = f.tell()
        f.seek(max(size - 1, 0))
        needs_nl = size > 0 and f.read(1) != b"\n"
    with open(pool_path, "a", newline="") as f:
        if needs_nl:
            f.write("\n")
        w = csv.DictWriter(f, fieldnames=header, lineterminator="\n")
        w.writerows(added)
    print(f"appended {len(added):,} rows ({skipped} duplicates skipped); by tier: {dict(tiers)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
