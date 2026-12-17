#!/usr/bin/env python3
"""
gen_sym9_mono.py -- grow the pool of ONE-BOARD symmetric 9x9 / 2-star puzzles (boards with exactly one solution)
that feeds the `9x9_symmetric_mono` book (library/symmetry/mono_sym_9x9.csv).

    venv/bin/python gen_sym9_mono.py 180:4 diag:4 --minutes 10          # kind:workers pairs, all run at once
    venv/bin/python gen_sym9_mono.py diag:8 translate:2 t180:2 --minutes 120
    venv/bin/python gen_sym9_mono.py --also scratch_boards.csv           # just import + score + append existing boards

Kinds (the only ones that can have a unique solution at 9x9/2-star; a board's unique solution must be symmetric under
every symmetry the board has, and 9x9/2-star solutions can only be 180-degree or diagonal symmetric -- mirror, rot90,
double-diagonal, double-mirror, octo and every tmirror/tdmirror/t... hybrid with those found 0 boards in probes):
    180        rot_180
    diag       diagonal
    translate  vsplit3 translation, no other symmetry
    t180       rot_180 + vsplit3
Generation yield varies enormously: 180 ~ 4 unique boards/core-second, diag ~ 1.2/core-minute, translate ~ 1/core-minute
(and mostly beyond the scorer), t180 ~ 0.3/core-minute.

New boards are deduplicated (rotations/reflections/relabelings) against the pool and each other, scored with the current
scorer, named `puzzle_<id>_<kind>` and appended with all columns the other pools use (name,N,board_1,solution,score,tier,is_solved).
"""
import argparse
import csv
import os
import random
import sys
import time
from collections import Counter
from concurrent.futures import ProcessPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
POOL = os.path.join(HERE, 'library', 'symmetry', 'mono_sym_9x9.csv')
N = 9
STARS = 2
KINDS = {'180': ('rot_180', 'none'), 'diag': ('diagonal', 'none'),
         'translate': ('none', 'vsplit3'), 't180': ('rot_180', 'vsplit3')}
FIELDS = ['name', 'N', 'board_1', 'solution', 'score', 'tier', 'is_solved']
csv.field_size_limit(10 ** 9)


def _worker(job):
    kind, minutes, seed = job
    import contextlib
    import io
    with contextlib.redirect_stdout(io.StringIO()):
        from mono_comparator import MonoComparator
        from symmetric_generator import SymmetricGenerator

        class UniqueOK(SymmetricGenerator):     # SymmetricGenerator normally rejects uniquely solvable boards
            def _make_result(self, grid, solutions=None, stars_per_unit=None, min_solutions=None):
                return super()._make_result(grid, solutions=solutions, stars_per_unit=stars_per_unit, min_solutions=1)

        random.seed(seed)
        sym, trans = KINDS[kind]
        rows = []
        comp = MonoComparator(UniqueOK(N, symmetry_type=sym, translation_type=trans, stars_per_unit=STARS), N, rows)
        deadline = time.time() + minutes * 60
        attempts = 0
        while time.time() < deadline:
            comp._next_pair()
            attempts += 1
    return kind, [(r['board_1'], r['solution']) for r in rows], attempts


def read_pool(path):
    if not os.path.exists(path):
        return []
    with open(path, newline='') as f:
        rd = csv.DictReader(f)
        if rd.fieldnames != FIELDS:
            sys.exit(f'{path}: header {rd.fieldnames} is not {FIELDS}')
        return list(rd)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('jobs', nargs='*', help='kind:workers, e.g. 180:4 diag:4')
    ap.add_argument('--minutes', type=float, default=10.0)
    ap.add_argument('--pool', default=POOL)
    ap.add_argument('--seed', type=int)
    ap.add_argument('--also', action='append', default=[],
                    help='extra csv of boards (columns board_1,solution; any names; kind taken from a `kind` column or the name suffix)')
    a = ap.parse_args()
    seed = a.seed if a.seed is not None else random.SystemRandom().randrange(2 ** 32)

    from puzzle_deduper import PuzzleDeduper
    from scorer import StarBattlePuzzle, TIER_ORDER, score_puzzles_parallel

    pool = read_pool(a.pool)
    ded = PuzzleDeduper()
    for r in pool:
        ded.register([r['board_1']], N)
    next_id = max([int(r['name'].split('_')[1]) for r in pool] + [0]) + 1

    found = []      # (kind, board, solution)
    jobs = []
    for spec in a.jobs:
        kind, _, w = spec.partition(':')
        if kind not in KINDS:
            sys.exit(f'unknown kind {kind!r}; choose from {sorted(KINDS)}')
        for i in range(int(w or 1)):
            jobs.append((kind, a.minutes, f'{seed}-{kind}-{i}'))
    if jobs:
        print(f'seed={seed}; {len(jobs)} workers for {a.minutes:g} min: ' + ' '.join(a.jobs), flush=True)
        with ProcessPoolExecutor(len(jobs)) as ex:
            for kind, rows, attempts in ex.map(_worker, jobs):
                print(f'  {kind}: {len(rows)} unique boards from {attempts} attempts', flush=True)
                found += [(kind, b, s) for b, s in rows]
    for path in a.also:
        with open(path, newline='') as f:
            for r in csv.DictReader(f):
                kind = r.get('kind') or r['name'].rsplit('_', 1)[-1]
                if kind not in KINDS:
                    sys.exit(f'{path}: cannot tell the kind of {r["name"]}')
                found.append((kind, r['board_1'], r['solution']))

    fresh = []
    dups = Counter()
    for kind, b, s in found:
        if ded.is_duplicate([b], N):
            dups[kind] += 1
            continue
        ded.register([b], N)
        fresh.append((kind, b, s))
    print(f'{len(found)} boards found, {sum(dups.values())} duplicates dropped, {len(fresh)} new; scoring...', flush=True)
    if not fresh:
        return
    specs = []
    for i, (kind, b, s) in enumerate(fresh):
        specs.append((str(i), N, [b], s, STARS))
    results = score_puzzles_parallel(specs)
    out = []
    tiers = Counter()
    for i, (kind, b, s) in enumerate(fresh):
        solved, score, tier, error = results[str(i)]
        if error:
            print('  scorer error, row dropped:', error)
            continue
        out.append({'name': f'puzzle_{next_id}_{kind}', 'N': N, 'board_1': b, 'solution': s,
                    'score': score, 'tier': tier, 'is_solved': solved})
        next_id += 1
        tiers[(kind, tier)] += 1
    os.makedirs(os.path.dirname(a.pool), exist_ok=True)
    new_file = not os.path.exists(a.pool)
    with open(a.pool, 'a', newline='') as f:
        w = csv.DictWriter(f, fieldnames=FIELDS, lineterminator='\n')
        if new_file:
            w.writeheader()
        w.writerows(out)
    print(f'appended {len(out)} rows to {a.pool} (pool now {len(pool) + len(out)}):')
    for kind in KINDS:
        row = {t: tiers[(kind, t)] for t in TIER_ORDER if tiers[(kind, t)]}
        if row:
            print(f'  {kind:9s} {row}')


if __name__ == '__main__':
    main()
