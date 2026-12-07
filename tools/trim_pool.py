#!/usr/bin/env python3
"""
trim_pool.py <pool.csv> --rule TIER=SPEC [--rule ...] [--seed N] [--no-referenced] [--apply]

Shrink an oversized library pool while keeping what books need. Books pick puzzles spread evenly across a score range, so what matters
is having candidates at EVERY score value -- not the total count. This keeps up to `cap` puzzles per (tier, integer score) group, so
sparse tails survive intact and only the dense heaps are thinned. (A uniform "every Nth" sample would thin the tails just as hard.)

SPEC per tier (comma separated):
    all                  keep every row of the tier
    CAP                  keep up to CAP rows per integer score value
    CAP,HICAP@SPLIT      CAP for scores <= SPLIT, HICAP above it
    ...,top=N            additionally keep the N highest-scoring rows of the tier
    ...,bymask=K         additionally keep, per distinct void mask of board_1, K rows spread evenly across the score range (for pools made of
                         batches with different void patterns: keeps every pattern represented however hard the trim)
    ...,voidext=K        additionally keep, per score value, the K rows with the FEWEST and the K with the MOST void cells in board_1
                         (what the regionless `unsolved_extremes` rule picks from, so a trim never discards the extremes)
Tiers with no rule are DROPPED. Rows whose board appears in any data/*.csv (the live books, armory examples, ...) are always
kept unless --no-referenced. Rows keep their original relative order.

Default is a dry run (prints what would be kept). With --apply the original is first archived to <pool>.full-<date>.csv.gz next to the pool
(not matched by the *.csv globs the tools use), then replaced by the trimmed file.

    venv/bin/python trim_pool.py library/regionless/8x8.csv --rule Beginner=200 --rule Hard=200 --rule Expert=all \\
        --rule UNSOLVED=all --rule Grandmaster=25,2@450,top=500 --apply
"""
import argparse
import csv
import glob
import gzip
import os
import random
import shutil
import sys
import time
from collections import Counter, defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from board_utils import VOID_CHAR  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "..", "data")
csv.field_size_limit(10**9)


def parse_rule(spec):
    out = {"all": False, "cap": None, "hicap": None, "split": None, "top": 0, "voidext": 0, "bymask": 0}
    for part in spec.split(","):
        part = part.strip()
        if part == "all":
            out["all"] = True
        elif part.startswith("top="):
            out["top"] = int(part[4:])
        elif part.startswith("bymask="):
            out["bymask"] = int(part[7:])
        elif part.startswith("voidext="):
            out["voidext"] = int(part[8:])
        elif "@" in part:
            hi, split = part.split("@")
            out["hicap"], out["split"] = int(hi), float(split)
        else:
            out["cap"] = int(part)
    if not out["all"] and out["cap"] is None and not out["top"] and not out["voidext"] and not out["bymask"]:
        raise SystemExit(f"bad rule {spec!r}")
    return out


def referenced_boards():
    boards = set()
    for fn in glob.glob(os.path.join(DATA, "*.csv")):
        try:
            with open(fn, newline="") as f:
                for r in csv.DictReader(f):
                    if r.get("board_1"):
                        boards.add(r["board_1"])
        except Exception:
            pass
    return boards


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pool")
    ap.add_argument("--rule", action="append", default=[], help="TIER=SPEC (see module docstring)")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--no-referenced", action="store_true")
    ap.add_argument("--apply", action="store_true")
    a = ap.parse_args()
    rules = {}
    for r in a.rule:
        tier, spec = r.split("=", 1)
        rules[tier] = parse_rule(spec)
    refs = set() if a.no_referenced else referenced_boards()

    # pass 1: group row indices by (tier, int score); note referenced rows
    groups = defaultdict(list)
    voids = defaultdict(list)      # (tier, score) -> [(void cells, idx)] for tiers with a voidext rule
    masks = defaultdict(list)      # (tier, void mask) -> [(score, idx)] for tiers with a bymask rule
    referenced_idx = set()
    tier_counts = Counter()
    with open(a.pool, newline="") as f:
        rd = csv.DictReader(f)
        header = rd.fieldnames
        for i, r in enumerate(rd):
            t = r["tier"]
            tier_counts[t] += 1
            if r["board_1"] in refs:
                referenced_idx.add(i)
            if t in rules:
                groups[(t, int(float(r["score"])))].append(i)
                if rules[t]["voidext"]:
                    voids[(t, int(float(r["score"])))].append((r["board_1"].count(VOID_CHAR), i))
                if rules[t]["bymask"]:
                    mask = tuple(j for j, ch in enumerate(r["board_1"]) if ch == VOID_CHAR)
                    masks[(t, mask)].append((float(r["score"]), i))
    total = sum(tier_counts.values())
    rng = random.Random(a.seed)

    keep = set()
    for (t, sc), idxs in sorted(groups.items()):
        rule = rules[t]
        if rule["all"]:
            keep.update(idxs)
            continue
        cap = rule["cap"]
        if rule["hicap"] is not None and sc > rule["split"]:
            cap = rule["hicap"]
        if cap is not None:
            keep.update(idxs if len(idxs) <= cap else rng.sample(idxs, cap))
    for (t, _), lst in masks.items():
        k = rules[t]["bymask"]
        lst.sort()
        if len(lst) <= k:
            keep.update(i for _, i in lst)
        else:
            keep.update(lst[round(j * (len(lst) - 1) / (k - 1)) if k > 1 else len(lst) // 2][1] for j in range(k))
    for (t, sc), lst in voids.items():
        k = rules[t]["voidext"]
        lst.sort()
        keep.update(i for _, i in lst[:k])
        keep.update(i for _, i in lst[-k:])
    for t, rule in rules.items():
        if rule["top"]:
            ordered = sorted((sc, i) for (tt, sc), idxs in groups.items() if tt == t for i in idxs)
            keep.update(i for _, i in ordered[-rule["top"]:])
    n_ref_extra = len(referenced_idx - keep)
    keep |= referenced_idx

    # pass 2: tally what is kept
    kept_tiers = Counter()
    rows_out = []
    with open(a.pool, newline="") as f:
        rd = csv.reader(f)
        next(rd)
        ti = header.index("tier")
        for i, row in enumerate(rd):
            if i in keep:
                kept_tiers[row[ti]] += 1
                rows_out.append(row)
    print(f"{a.pool}: {total:,} rows -> keeping {len(rows_out):,} ({100 * len(rows_out) / total:.1f}%); "
          f"{len(referenced_idx):,} rows are referenced by data/ books ({n_ref_extra} of them added beyond the rules)")
    for t in sorted(tier_counts, key=lambda x: -tier_counts[x]):
        print(f"   {t:12} {tier_counts[t]:>9,} -> {kept_tiers.get(t, 0):>8,}" + ("" if t in rules else "   (no rule: dropped, except referenced rows)"))
    if not a.apply:
        print("dry run; re-run with --apply to archive the original and write the trimmed pool")
        return 0

    stamp = time.strftime("%Y%m%d")
    archive = f"{a.pool[:-4] if a.pool.endswith('.csv') else a.pool}.full-{stamp}.csv.gz"
    with open(a.pool, "rb") as src, gzip.open(archive, "wb", compresslevel=6) as dst:
        shutil.copyfileobj(src, dst)
    tmp = a.pool + ".trimmed.tmp"
    with open(tmp, "w", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(header)
        w.writerows(rows_out)
    os.replace(tmp, a.pool)
    print(f"archived original -> {archive} ({os.path.getsize(archive) / 1e6:.0f} MB); wrote trimmed pool ({os.path.getsize(a.pool) / 1e6:.0f} MB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
