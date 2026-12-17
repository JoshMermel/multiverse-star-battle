#!/usr/bin/env python3
"""
verify_book_order.py [dir-or-csv ...]   (default: ../data)

Checks that books are ordered the way build_books.py promises: tier blocks in difficulty order (Beginner, Medium, Hard, Symmetry, Expert,
Grandmaster, UNSOLVED -- so the bonus rows trail the main ones) and, inside each tier block, ascending score (UNSOLVED bonus rows are the exception: easiest = highest score first, so descending). Books that are meant to be
in another order (shuffled `daily_*`, the hand-ordered `signoff`, armory/tmp files, `not_for_humans`) are skipped. Prints one line per
book that breaks either rule, then a summary.
"""
import csv
import glob
import os
import sys

csv.field_size_limit(10**9)
RANK = {"Beginner": 0, "Medium": 1, "Hard": 2, "Symmetry": 3, "Expert": 4, "Grandmaster": 5, "UNSOLVED": 6}
SKIP_PREFIX = ("daily_", "armory", "tmp", "not_for_humans", "signoff")
HERE = os.path.dirname(os.path.abspath(__file__))


def check(path):
    rows = list(csv.DictReader(open(path, newline="")))
    if not rows or "tier" not in rows[0]:
        return None
    tier_viol = score_viol = 0
    first = None
    prev_t = -1
    prev_s = None
    for i, r in enumerate(rows):
        t, s = RANK.get(r["tier"], -1), float(r["score"])
        if t < prev_t:
            tier_viol += 1
            first = first or f"row {i + 2}: {r['tier']} after {rows[i - 1]['tier']}"
        elif t == prev_t and prev_s is not None and (s > prev_s if r["tier"] == "UNSOLVED" else s < prev_s):
            score_viol += 1
            first = first or f"row {i + 2}: score {s:g} after {prev_s:g} ({r['tier']})"
        prev_t, prev_s = max(t, prev_t), (s if t >= prev_t else prev_s)
    return len(rows), tier_viol, score_viol, first


def main():
    targets = sys.argv[1:] or [os.path.join(HERE, "..", "data")]
    files = []
    for t in targets:
        files += sorted(glob.glob(os.path.join(t, "*.csv"))) if os.path.isdir(t) else [t]
    bad = checked = 0
    for f in files:
        name = os.path.basename(f)[:-4]
        if name.startswith(SKIP_PREFIX):
            continue
        res = check(f)
        if res is None:
            continue
        checked += 1
        n, tv, sv, first = res
        if tv or sv:
            bad += 1
            print(f"{name:34} {n:5} rows: {tv} tier-order and {sv} score-order violations; first: {first}")
    print(f"{checked} books checked, {bad} out of order")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
