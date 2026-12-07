#!/usr/bin/env python3
"""
unsolved_sync.py

Check that every UNSOLVED row in a live data/<book>.csv also exists in the book's library source pool
(matched on the full board tuple), and optionally copy the missing ones over. UNSOLVED bonus rows are
meant to be drawn from the pool (hardest N = fewest cells decided before the solver stuck), so they must
live there.

    python3 unsolved_sync.py            # report only
    python3 unsolved_sync.py --apply    # append missing rows to their pools

Copied rows keep their data/ columns; for grouped books the row name gets the pool's group suffix if the
book's group patterns can identify one (otherwise it is copied as-is and reported). Their stored score may be
in the OLD meaning (rule-weight sum) rather than the new "cells decided" -- rescore them (the report says which).
"""
import csv
import os
import sys
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_books as bb
from board_utils import board_columns

csv.field_size_limit(10**9)


def _append_rescored(path, header, cols, missing, specs):
    """Rescore the missing rows with the current scorer, then append them to the pool."""
    import subprocess, tempfile
    fields = [c for c in header if c not in ("score", "tier", "is_solved")]
    with tempfile.TemporaryDirectory() as td:
        inp, outp = os.path.join(td, "in.csv"), os.path.join(td, "out.csv")
        with open(inp, "w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=fields, lineterminator="\n")
            w.writeheader()
            for o, r in missing:
                w.writerow({c: r.get(c, "") for c in fields})
        py = os.path.join(bb.HERE, "venv", "bin", "python")
        subprocess.run([py, os.path.join(bb.HERE, "gen_puzzles.py"), "score", "--skip-dedup",
                        "--input", inp, "--output", outp], check=True, capture_output=True)
        with open(outp, newline="") as f:
            scored = list(csv.DictReader(f))
    with open(path, "a", newline="") as f:
        w = csv.DictWriter(f, fieldnames=header, lineterminator="\n")
        w.writerows(scored)
    for r in scored:
        print(f"   copied {r['name']}: tier {r['tier']}, score {r['score']}")
    print(f"   -> appended {len(scored)} rescored rows to {os.path.relpath(path, bb.LIB_DIR)}")


def main():
    apply = "--apply" in sys.argv
    specs = {s["out"]: s for s in bb.load_specs()}
    by_pool = defaultdict(list)   # source -> [(out, row dict)]
    no_recipe, clean = [], []
    for fn in sorted(os.listdir(bb.DATA_DIR)):
        if not fn.endswith(".csv"):
            continue
        out = fn[:-4]
        with open(os.path.join(bb.DATA_DIR, fn), newline="") as f:
            rows = [r for r in csv.DictReader(f) if r.get("tier") == "UNSOLVED"]
        if not rows:
            continue
        if out not in specs:
            no_recipe.append((out, len(rows)))
            continue
        for r in rows:
            by_pool[specs[out]["source"]].append((out, r))

    total_missing = 0
    for source, items in sorted(by_pool.items()):
        path = os.path.join(bb.LIB_DIR, source)
        with open(path, newline="") as f:
            rd = csv.DictReader(f)
            header = rd.fieldnames
            cols = board_columns(header)
            have = {tuple(r[c] for c in cols) for r in rd}
        missing = [(o, r) for o, r in items if tuple(r[c] for c in cols) not in have]
        rotated = []
        if missing:   # a puzzle may be in the pool in another orientation: check the canonical fingerprint
            from puzzle_deduper import PuzzleDeduper
            ded = PuzzleDeduper()
            with open(path, newline="") as f:
                for r in csv.DictReader(f):
                    ded.register([r[c] for c in cols], int(r["N"]))
            still = []
            for o, r in missing:
                (rotated if ded.is_duplicate([r[c] for c in cols], int(r["N"])) else still).append((o, r))
            missing = still
        total_missing += len(missing)
        print(f"{source:48} {len(items):3} UNSOLVED rows in data/ ({', '.join(sorted({o for o, _ in items}))}); "
              f"{len(missing)} MISSING from the pool" + (f", {len(rotated)} present in another orientation" if rotated else ""))
        if missing and apply:
            _append_rescored(path, header, cols, missing, specs)
    if no_recipe:
        print("\nUNSOLVED rows in data/ books with NO recipe (not checked):", no_recipe)
    print(f"\ntotal missing: {total_missing}" + ("" if apply else "  (run with --apply to copy them over)"))


if __name__ == "__main__":
    main()
