#!/usr/bin/env python3
"""
tag_expert_rules.py <pool.csv> [--dry-run]

Relabel a library pool's Expert (and Grandmaster/UNSOLVED) rows with a name suffix naming the Expert-tier rule(s) their solve uses, so a recipe can
split the Expert tier by rule with build_books.py's `groups`/`shares`:

    puzzle_1793128        ->  puzzle_1793128_ra       region algebra only
                              puzzle_1793129_tpq      tile pair quota fill only
                              puzzle_1793130_ls3      3-row/col line sync only
                              puzzle_1793131_ratpq    both region algebra and tile pair quota fill
    Grandmaster rows      ->  puzzle_<id>_gm          (so a recipe can draw its Grandmaster bonus rows from the same grouped pool)
    UNSOLVED rows         ->  puzzle_<id>_uns         (likewise for `unsolved_extremes` / UNSOLVED bonus rows)

Rules without a short name below get their rule name with underscores removed. A solve with several Expert rules gets all their codes,
sorted and joined. Existing suffixes are replaced, so rerun this after every rescore of the pool (a rescore can move a puzzle between
rule sets). Rows of other tiers are untouched; the original is saved next to the pool as <pool>.csv.pre-tag.

    venv/bin/python tag_expert_rules.py library/regionless/6x6.csv
"""
import argparse
import csv
import os
import re
import shutil
import sys
from collections import Counter
from concurrent.futures import ProcessPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
csv.field_size_limit(10**9)

SHORT = {
    "rule_region_algebra": "ra",
    "rule_tile_pair_quota_fill": "tpq",
    "rule_3_row_col_line_sync_rows": "ls3",
    "rule_3_row_col_line_sync_cols": "ls3",
    "rule_6_plus_adjacent_rows": "adj6",
    "rule_6_plus_adjacent_cols": "adj6",
    "rule_3_disjoint_rows": "dis3",
    "rule_3_disjoint_cols": "dis3",
    "rule_region_pair_contains_pair": "rpcp",
    "rule_region_pair_tile_star": "rppf",
    "rule_region_pair_stars": "rppf",
    "rule_region_pair_tile_dots": "rppf",
    "rule_region_pair_dots": "rppf",
}


def code(rule):
    return SHORT.get(rule) or rule.replace("rule_", "").replace("_", "")


def job(row):
    from trace_solve import trace_solve
    boards = [row[c] for c in sorted(c for c in row if c.startswith("board_"))]
    n = int(row["N"])
    stars = max((row["solution"][r * n:(r + 1) * n].count("x") for r in range(n)), default=1) or 1
    trace = trace_solve(n, boards, row["solution"], stars, uncap_grandmaster=True)[0]
    return sorted({code(e[0]) for e in trace if e[2] == "Expert"})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pool")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    with open(a.pool, newline="") as f:
        rd = csv.DictReader(f)
        header = rd.fieldnames
        rows = list(rd)
    todo = [r for r in rows if r["tier"] == "Expert"]
    with ProcessPoolExecutor() as ex:
        codes = list(ex.map(job, todo, chunksize=50))
    tag = {id(r): "".join(c) or "x" for r, c in zip(todo, codes)}
    counts = Counter()
    for r in rows:
        if r["tier"] not in ("Expert", "Grandmaster", "UNSOLVED"):
            continue
        suffix = {"Grandmaster": "gm", "UNSOLVED": "uns"}.get(r["tier"]) or tag[id(r)]
        r["name"] = re.sub(r"^(puzzle_\d+)(_.*)?$", rf"\1_{suffix}", r["name"])
        counts[(r["tier"], suffix)] += 1
    for k, v in sorted(counts.items()):
        print(f"  {k[0]:12} _{k[1]:8} {v:6}")
    if a.dry_run:
        return 0
    backup = a.pool + ".pre-tag"
    if not os.path.exists(backup):
        shutil.copyfile(a.pool, backup)
    tmp = a.pool + ".tag.tmp"
    with open(tmp, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=header, lineterminator="\n")
        w.writeheader()
        w.writerows(rows)
    os.replace(tmp, a.pool)
    print(f"tagged {sum(counts.values()):,} rows in {a.pool} (original: {backup})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
