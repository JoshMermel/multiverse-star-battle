#!/usr/bin/env python3
"""
gen_twin_pool.py -- grow a "symmetric twin" pool at any size/star count: a symmetric board paired with a rotated/reflected
copy of itself (SelfComparator over a SymmetricGenerator), generated for several KINDS at once, scored with the current
scorer, deduplicated (rotations/reflections/relabelings) against the pool and each other, and appended.

    venv/bin/python gen_twin_pool.py 180:4 translate:2 diag:1 mirror:1 --minutes 180 [--n 10 --stars 2] [--pool FILE]
    venv/bin/python gen_twin_pool.py --also raw_pairs.csv                  # only import existing (unscored) pairs

Kinds (symmetry of the board, translation type); translate / t180 / tmirror alternate vsplit and hsplit by worker:
    180        rot_180               mirror     mirror                diag   diagonal
    translate  none + split          t180       rot_180 + split       tmirror  mirror + split
Defaults: --n 10 --stars 2 --pool library/symmetry/symmetric_twin_10x10.csv. At N=10, t180/tmirror are invalid (the split
sub-board has mismatched parity) and double_mirror / double_diagonal / rot_90 produce nothing (see tools/library/sym_data2/NOTES.md
and the 10x10 note in books/TODO.md).

The run proceeds in --chunk-minutes rounds (default 20): after each round the new pairs are scored and appended, so a kill
loses at most one round. Rows are named `puzzle_<id>_<kind>_<transform>` (transform = the twin transform: rot90, rot180,
flip_diag, ...), the convention books/symmetry.toml groups on. Columns: name,N,board_1,board_2,solution,score,tier,is_solved.
"""
import argparse
import csv
import os
import random
import re
import sys
import time
from collections import Counter
from concurrent.futures import ProcessPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
KINDS = {'180': ('rot_180', ['none']), 'diag': ('diagonal', ['none']), 'mirror': ('mirror', ['none']),
         'translate': ('none', ['vsplit', 'hsplit']), 't180': ('rot_180', ['vsplit', 'hsplit']),
         'tmirror': ('mirror', ['vsplit', 'hsplit'])}
FIELDS = ['name', 'N', 'board_1', 'board_2', 'solution', 'score', 'tier', 'is_solved']
csv.field_size_limit(10 ** 9)


def _worker(job):
    kind, widx, minutes, seed, n, stars = job
    import contextlib
    import io
    with contextlib.redirect_stdout(io.StringIO()):
        from self_comparator import SelfComparator
        from symmetric_generator import SymmetricGenerator
        sym, translations = KINDS[kind]
        translation = translations[widx % len(translations)]
        random.seed(seed)
        rows = []
        comp = SelfComparator(SymmetricGenerator(n, symmetry_type=sym, translation_type=translation,
                                                 stars_per_unit=stars), n, rows)
        deadline = time.time() + minutes * 60
        attempts = 0
        while time.time() < deadline:
            comp._next_pair()
            attempts += 1
    return kind, [(r['board_1'], r['board_2'], r['solution'], r['name'].split('_', 2)[2]) for r in rows], attempts


def read_pool(path):
    if not os.path.exists(path):
        return []
    with open(path, newline='') as f:
        rd = csv.DictReader(f)
        if rd.fieldnames != FIELDS:
            sys.exit(f'{path}: header {rd.fieldnames} is not {FIELDS}')
        return list(rd)


def score_and_append(found, pool_path, n, stars, ded, next_id):
    """found: [(kind, board_1, board_2, solution, transform)]. Returns (rows_appended, next_id)."""
    from scorer import TIER_ORDER, score_puzzles_parallel
    fresh, dups = [], 0
    for item in found:
        boards = [item[1], item[2]]
        if ded.is_duplicate(boards, n):
            dups += 1
            continue
        ded.register(boards, n)
        fresh.append(item)
    print(f'  {len(found)} pairs, {dups} duplicates dropped, {len(fresh)} new; scoring...', flush=True)
    if not fresh:
        return 0, next_id
    specs = [(str(i), n, [b1, b2], sol, stars) for i, (_, b1, b2, sol, _) in enumerate(fresh)]
    results = score_puzzles_parallel(specs)
    out, tiers = [], Counter()
    for i, (kind, b1, b2, sol, tr) in enumerate(fresh):
        solved, score, tier, error = results[str(i)]
        if error:
            print('  scorer error, row dropped:', error)
            continue
        out.append({'name': f'puzzle_{next_id}_{kind}_{tr}', 'N': n, 'board_1': b1, 'board_2': b2, 'solution': sol,
                    'score': score, 'tier': tier, 'is_solved': solved})
        next_id += 1
        tiers[(kind, tier)] += 1
    os.makedirs(os.path.dirname(pool_path), exist_ok=True)
    new_file = not os.path.exists(pool_path)
    with open(pool_path, 'a', newline='') as f:
        w = csv.DictWriter(f, fieldnames=FIELDS, lineterminator='\n')
        if new_file:
            w.writeheader()
        w.writerows(out)
    for kind in KINDS:
        row = {t: tiers[(kind, t)] for t in TIER_ORDER if tiers[(kind, t)]}
        if row:
            print(f'    {kind:9s} {row}', flush=True)
    return len(out), next_id


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('jobs', nargs='*', help='kind:workers, e.g. 180:4 translate:2')
    ap.add_argument('--minutes', type=float, default=60.0, help='total wall minutes')
    ap.add_argument('--chunk-minutes', type=float, default=20.0)
    ap.add_argument('--n', type=int, default=10)
    ap.add_argument('--stars', type=int, default=2)
    ap.add_argument('--pool', default=os.path.join(HERE, 'library', 'symmetry', 'symmetric_twin_10x10.csv'))
    ap.add_argument('--seed', type=int)
    ap.add_argument('--also', action='append', default=[],
                    help='csv of unscored pairs (name, board_1, board_2, solution); name must be puzzle_<id>_<kind>[_v|_h]_<transform>')
    a = ap.parse_args()
    seed = a.seed if a.seed is not None else random.SystemRandom().randrange(2 ** 32)

    from puzzle_deduper import PuzzleDeduper
    pool = read_pool(a.pool)
    ded = PuzzleDeduper()
    for r in pool:
        ded.register([r['board_1'], r['board_2']], a.n)
    next_id = max([int(r['name'].split('_')[1]) for r in pool] + [0]) + 1
    total_added = 0

    imported = []
    pat = re.compile(r'puzzle_\d+_(translate|t180|tmirror)(?:_[vh])?_(.+)|puzzle_\d+_(180|diag|mirror)_(.+)')
    for path in a.also:
        with open(path, newline='') as f:
            for r in csv.DictReader(f):
                m = pat.fullmatch(r['name'])
                if not m:
                    sys.exit(f'{path}: cannot read kind/transform from {r["name"]}')
                kind, tr = (m.group(1), m.group(2)) if m.group(1) else (m.group(3), m.group(4))
                imported.append((kind, r['board_1'], r['board_2'], r['solution'], tr))
    if imported:
        print(f'importing {len(imported)} pairs', flush=True)
        added, next_id = score_and_append(imported, a.pool, a.n, a.stars, ded, next_id)
        total_added += added

    if a.jobs:
        deadline = time.time() + a.minutes * 60
        rnd = 0
        while time.time() < deadline - 5:
            chunk = min(a.chunk_minutes, (deadline - time.time()) / 60)
            jobs = []
            for spec in a.jobs:
                kind, _, w = spec.partition(':')
                if kind not in KINDS:
                    sys.exit(f'unknown kind {kind!r}; choose from {sorted(KINDS)}')
                for i in range(int(w or 1)):
                    jobs.append((kind, i, chunk, f'{seed}-{rnd}-{kind}-{i}', a.n, a.stars))
            print(f'round {rnd + 1}: {len(jobs)} workers for {chunk:.1f} min ({" ".join(a.jobs)})', flush=True)
            found = []
            with ProcessPoolExecutor(len(jobs)) as ex:
                for kind, rows, attempts in ex.map(_worker, jobs):
                    found += [(kind, b1, b2, sol, tr) for b1, b2, sol, tr in rows]
                    print(f'    {kind}: {len(rows)} pairs from {attempts} attempts', flush=True)
            added, next_id = score_and_append(found, a.pool, a.n, a.stars, ded, next_id)
            total_added += added
            rnd += 1
    print(f'done: +{total_added} rows; pool {a.pool} now {len(pool) + total_added}')


if __name__ == '__main__':
    main()
