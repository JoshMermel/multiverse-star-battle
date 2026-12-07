#!/usr/bin/env python3
"""
gen_signoff.py [--count N] [--pairs TH,AN,...] [--tiers Medium,Hard,...] [--workers 8] [--pool library/signoff/letter_pairs.csv]

Grow the `signoff` pool: for each letter pair, generate N letter_pair puzzles (8x8, 1 star: board 1 is the first letter, board 2 the
second), score them with the current scorer, name them `puzzle_<id>_<PAIR>`, and append the ones in --tiers to the pool
(append_to_pool.py skips rotation/reflection duplicates). The `signoff` book takes the single hardest Expert per pair.

About 0.6% of letter-pair puzzles are Expert (TH: 12 of 2000), at ~40 puzzles/s per worker, so a hunt for very hard Experts needs
tens of thousands of puzzles per pair. For a hunt keep only the top of the distribution: --tiers Expert,Grandmaster,UNSOLVED.

    venv/bin/python gen_signoff.py --count 2000                                   # the default few-hundred-per-pair fill
    venv/bin/python gen_signoff.py --count 200000 --tiers Expert,Grandmaster      # overnight hunt
"""
import argparse
import csv
import os
import subprocess
import sys
import tempfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
PY = os.path.join(HERE, "venv", "bin", "python")
POOL = os.path.join(HERE, "library", "signoff", "letter_pairs.csv")
PAIRS = "TH,AN,KS,FO,RP,LA,YI,NG"          # the message, in book order
csv.field_size_limit(10**9)


def generate(pair, count, td):
    out = os.path.join(td, f"{pair}.csv")
    cmd = [PY, os.path.join(HERE, "gen_puzzles.py"), "generate", "--mode", "letter_pair", "--char1", pair[0], "--char2", pair[1],
           "--n", "8", "--count", str(count), "--output", out, "--score-after"]
    subprocess.run(cmd, check=True, capture_output=True)
    scored = out[:-4] + "_scored.csv"
    with open(scored, newline="") as f:
        rows = list(csv.DictReader(f))
    print(f"{pair}: generated {len(rows)}; by tier {dict(Counter(r['tier'] for r in rows))}", flush=True)
    return pair, rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--count", type=int, default=2000, help="puzzles to generate per pair")
    ap.add_argument("--pairs", default=PAIRS)
    ap.add_argument("--tiers", default="Medium,Hard,Expert,Grandmaster,UNSOLVED", help="tiers to append to the pool")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--pool", default=POOL)
    a = ap.parse_args()
    pairs = a.pairs.split(",")

    with open(a.pool, newline="") as f:
        rd = csv.DictReader(f)
        header = rd.fieldnames
        next_id = 1 + max((int(r["name"].split("_")[1]) for r in rd), default=0)

    with tempfile.TemporaryDirectory() as td, ThreadPoolExecutor(a.workers) as ex:
        results = list(ex.map(lambda p: generate(p, a.count, td), pairs))
        new = os.path.join(td, "new.csv")
        with open(new, "w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=header, lineterminator="\n")
            w.writeheader()
            for pair, rows in results:
                for r in rows:
                    r = {k: r[k] for k in header}
                    r["name"] = f"puzzle_{next_id}_{pair}"
                    next_id += 1
                    w.writerow(r)
        subprocess.run([PY, os.path.join(HERE, "append_to_pool.py"), a.pool, new, "--tiers", a.tiers], check=True)


if __name__ == "__main__":
    sys.exit(main())
