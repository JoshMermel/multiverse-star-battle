#!/usr/bin/env python3
"""
gen_sym9.py -- fill library/sym_data2/<name>.csv (9x9, 2-star symmetry-pair corpora; see
library/sym_data2/NOTES.md for what each name means and why some rows don't exist).

    venv/bin/python gen_sym9.py run    --target 400 [--workers 8] [--deadline-hours 10] [--only 7,18a] [--outdir DIR]
    venv/bin/python gen_sym9.py report [--target 400] [--outdir DIR]
    venv/bin/python gen_sym9.py merge  [--outdir DIR]        # fold <name>.shard<k>.csv files into <name>.csv
    venv/bin/python gen_sym9.py finalize [--outdir DIR]        # just re-sort every CSV (crash recovery)

One long-lived process per combo (pool-based comparators speed up as their pool grows). Every --chunk-seconds the
new pairs are deduplicated (incl. rotations/reflections, also against rows already in the file), scored in-process
and appended to <name>.csv, with columns name,N,board_1,board_2,solution,score,tier,is_solved. EVERY scored pair is
kept (any tier, any score, Grandmaster/UNSOLVED included); only pairs in a tier AND inside that tier's current score
band (books/two_star.toml [ranges.9x9]) count toward the target.

With --needs FILE (written by `sym9_book.py needs --write`) each file instead gets its own absolute in-band
target per tier, tiers not listed are not chased, and files already satisfied are skipped; --target is ignored.
Per-tier targets are otherwise the usual 10/40/40/10 split of --target (Beginner/Medium/Hard/Expert). A combo stops when
every tier is full or hopeless, where a tier is hopeless once the combo has run >= --floor-min minutes and the
tier's observed in-band rate projects past --cap-min minutes of total run time (0 in-band hits counts as hopeless).
A combo also stops at --cap-min minutes of running, and every combo stops at the global deadline. When a combo ends
its file is sorted by tier, then by score within the tier (UNSOLVED last), the same order gen_puzzles.py score uses.
Re-running appends to existing files (existing rows count toward the target), so phases can be chained.
"""
import argparse
import csv
import json
import math
import multiprocessing as mp
import os
import random
import sys
import time
import tomllib

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
DEFAULT_OUT = os.path.join(HERE, 'library', 'sym_data2')
N = 9
STARS = 2
SHARE = {'Beginner': 0.1, 'Medium': 0.4, 'Hard': 0.4, 'Expert': 0.1}
FIELDS = ['name', 'N', 'board_1', 'board_2', 'solution', 'score', 'tier', 'is_solved']

# symmetry shorthand -> (symmetry_type, translation_type); the 'T*' ones tile 3 copies of a sub-board.
GENS = {
    'R180': ('rot_180', 'none'), 'R90': ('rot_90', 'none'), 'DIAG': ('diagonal', 'none'),
    'MIRROR': ('mirror', 'none'), 'DMIRROR': ('double_mirror', 'none'), 'DDIAG': ('double_diagonal', 'none'),
    'OCTO': ('octo', 'none'), 'TRANS_V': ('none', 'vsplit3'), 'TRANS_H': ('none', 'hsplit3'),
    'T180': ('rot_180', 'vsplit3'), 'TDMIRROR': ('double_mirror', 'vsplit3'),
    'TMIRROR_V': ('mirror', 'vsplit3'), 'TMIRROR_H': ('mirror', 'hsplit3'),
}

# name -> (gen_a, gen_b or None for single-generator pooling, alignment or None).
# Rows 24/28/34/35/42 (and 4, 11) are deliberately LUMPED -- both translation-axis relationships -- like 8x8.
COMBOS = {}


def _add(name, a, b=None, align=None):
    COMBOS[name] = (a, b, align)


_add('2', 'T180', 'OCTO'); _add('3', 'TDMIRROR', 'DDIAG'); _add('4', 'TDMIRROR', 'T180')
_add('6', 'DDIAG', 'T180'); _add('7', 'DMIRROR', 'T180'); _add('8', 'DDIAG', 'DMIRROR')
_add('9a', 'R180', 'OCTO'); _add('10', 'DIAG', 'OCTO'); _add('11', 'T180')
_add('12a', 'R180', 'DMIRROR'); _add('12b', 'R90', 'DMIRROR')
_add('14a', 'TDMIRROR', 'R180'); _add('14b', 'TDMIRROR', 'R90'); _add('15', 'DIAG', 'DDIAG')
_add('16a', 'R180', 'T180'); _add('16b', 'R90', 'T180'); _add('17a', 'R180', 'DDIAG'); _add('17b', 'R90', 'DDIAG')
_add('18a', 'R180'); _add('18b', 'R180', 'R90'); _add('19', 'DIAG', None, ('diagonal', 'aligned'))
_add('21a', 'DDIAG', 'TMIRROR_V'); _add('21b', 'DDIAG', 'TMIRROR_H')
_add('24a', 'T180', 'TMIRROR_V'); _add('24b', 'T180', 'TMIRROR_H')
_add('26a', 'TMIRROR_V'); _add('26b', 'TMIRROR_V', 'TMIRROR_H'); _add('26c', 'TMIRROR_H')
_add('27', 'TDMIRROR', 'DIAG'); _add('28', 'TDMIRROR', 'TRANS_V'); _add('29', 'DDIAG', 'MIRROR')
_add('30', 'DMIRROR', 'DIAG'); _add('31', 'DDIAG', 'TRANS_V'); _add('32', 'DMIRROR', 'TRANS_V')
_add('33', 'DIAG', 'T180'); _add('34', 'MIRROR', 'T180'); _add('35', 'TRANS_V', 'T180')
_add('40a', 'R180', 'TMIRROR_V'); _add('40b', 'R180', 'TMIRROR_H')
_add('40c', 'R90', 'TMIRROR_V'); _add('40d', 'R90', 'TMIRROR_H')
_add('41a', 'MIRROR', 'TMIRROR_V'); _add('41b', 'MIRROR', 'TMIRROR_H')
_add('42a', 'TRANS_V', 'TMIRROR_V'); _add('42b', 'TRANS_V', 'TMIRROR_H')
_add('43', 'DIAG', None, ('diagonal', 'misaligned'))
_add('44a', 'R180', 'MIRROR'); _add('44b', 'R90', 'MIRROR'); _add('45a', 'R180', 'DIAG'); _add('45b', 'R90', 'DIAG')
_add('46', 'MIRROR', 'DIAG'); _add('47', 'DIAG', 'TRANS_V'); _add('48a', 'R180', 'TRANS_V'); _add('48b', 'R90', 'TRANS_V')
_add('49a', 'MIRROR', 'TRANS_V', ('axis', 'aligned')); _add('49b', 'MIRROR', 'TRANS_V', ('axis', 'misaligned'))
_add('50', 'MIRROR'); _add('51a', 'TRANS_V', 'TRANS_H', ('axis', 'misaligned'))
_add('51b', 'TRANS_V', 'TRANS_H', ('axis', 'aligned')); _add('52', 'TRANS_V', 'OCTO')
_add('53a', 'DIAG', 'TMIRROR_V'); _add('53b', 'DIAG', 'TMIRROR_H')
# NOT here (provably impossible at 9x9/2 star, see NOTES.md): 5, 9b, 13, 18c, and every tdiag row.

# Start the long/uncertain combos first so they don't form the tail of the run.
SLOW_FIRST = ['2', '3', '4', '15', '19', '26a', '26b', '26c', '27', '10', '11', '24b', '28', '53b', '24a',
              '53a', '33', '14b', '21a', '21b', '14a', '6']


def combo_order(names):
    rank = {n: i for i, n in enumerate(SLOW_FIRST)}
    return sorted(names, key=lambda n: (rank.get(n, len(SLOW_FIRST)), n))


def load_bands():
    with open(os.path.join(HERE, 'books', 'two_star.toml'), 'rb') as f:
        r = tomllib.load(f)['ranges']['9x9']
    return {t: tuple(r[t]) for t in SHARE}


def build_comparator(spec, rows):
    from symmetric_generator import SymmetricGenerator
    from symmetric_pool_comparator import SymmetricPoolComparator
    from asymmetric_pool_comparator import AsymmetricPoolComparator
    a, b, align = spec
    kw = {align[0] + '_alignment': align[1]} if align else {}

    def mk(g):
        sym, trans = GENS[g]
        return SymmetricGenerator(N, symmetry_type=sym, translation_type=trans, stars_per_unit=STARS)
    if b is None:
        return SymmetricPoolComparator(mk(a), N, rows, **kw)
    return AsymmetricPoolComparator(mk(a), mk(b), N, rows, **kw)


def tier_rank(tier):
    from scorer import TIER_ORDER, _TIER_RANK
    return _TIER_RANK.get(tier, len(TIER_ORDER))


def sort_key(row):
    solved = str(row['is_solved']) == 'True'
    return (tier_rank(row['tier']), float(row['score']) if solved else float('inf'))


def read_rows(path):
    if not os.path.exists(path):
        return []
    with open(path, newline='') as f:
        rd = csv.DictReader(f)
        if rd.fieldnames != FIELDS:     # e.g. a file overwritten by something else: never append to it
            raise ValueError(f'{path}: header {rd.fieldnames} is not {FIELDS}')
        return list(rd)


def write_sorted(path, rows):
    rows = sorted(rows, key=sort_key)
    tmp = path + '.tmp'
    with open(tmp, 'w', newline='') as f:
        w = csv.DictWriter(f, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows)
    os.replace(tmp, path)


def in_band_counts(rows, bands):
    c = {t: 0 for t in SHARE}
    for r in rows:
        t = r['tier']
        if t in bands and str(r['is_solved']) == 'True' and bands[t][0] <= float(r['score']) <= bands[t][1]:
            c[t] += 1
    return c


def _lock_path(outdir, fname):
    return os.path.join(outdir, f'.run.{fname}')


def _pid_alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def run_combo(task):
    """Run one combo/shard; holds a `.run.<name>[.shard<k>]` lock file (pid) so `merge` never touches a live shard."""
    name, outdir, shard = task[0], task[2], task[-1]
    fname = name if shard is None else f'{name}.shard{shard[0]}'
    lock = _lock_path(outdir, fname)
    with open(lock, 'w') as f:
        f.write(str(os.getpid()))
    try:
        return _run_combo(task)
    finally:
        try:
            os.remove(lock)
        except OSError:
            pass


def _run_combo(task):
    name, target, outdir, bands, deadline, floor_min, cap_min, chunk_s, seed, needs, shard = task
    # The comparators print every puzzle they find; keep the console clean.
    sys.stdout = open(os.devnull, 'w')
    random.seed(f'{seed}-{name}-{shard}')
    from scorer import StarBattlePuzzle, CompositeScorer
    # shard=(k, K): one of K independent processes working the same file; each writes <name>.shard<k>.csv and
    # chases 1/K of what is still missing; `gen_sym9.py merge` folds the shard files into <name>.csv afterwards.
    fname = name if shard is None else f'{name}.shard{shard[0]}'
    path = os.path.join(outdir, f'{fname}.csv')
    errlog = os.path.join(outdir, f'{fname}.errors.log')
    existing = read_rows(path)
    main_rows = existing if shard is None else read_rows(os.path.join(outdir, f'{name}.csv'))
    tgt = {t: math.ceil(SHARE[t] * target) for t in SHARE}
    if needs is not None:       # absolute in-band target per tier for this file; tiers not listed are not chased
        tgt = {t: needs.get(t, 0) for t in SHARE}
    if shard is not None:       # this shard's own file only has to supply its 1/K of the missing hits
        main_have = in_band_counts(main_rows, bands)
        tgt = {t: math.ceil(max(0, tgt[t] - main_have[t]) / shard[1]) for t in SHARE}
    have = in_band_counts(existing, bands)
    out_rows = []
    comp = build_comparator(COMBOS[name], out_rows)
    for r in main_rows + (existing if shard is not None else []):  # never re-emit a puzzle that is already in a file
        comp._deduper.register([r['board_1'], r['board_2']], N)
    next_id = max([int(r['name'].split('_')[1]) for r in main_rows + existing] + [0]) + 1
    if shard is not None:
        next_id += (shard[0] + 1) * 10_000_000     # keep puzzle names unique across shards
    scorer = CompositeScorer()
    t0 = time.time()
    new_have = {t: 0 for t in SHARE}
    consumed = 0
    reason = None
    while True:
        chunk_end = time.time() + chunk_s
        while time.time() < chunk_end and time.time() < deadline:
            comp._next_pair()
        fresh = out_rows[consumed:]
        consumed = len(out_rows)
        scored = []
        for r in fresh:
            puzzle = StarBattlePuzzle(N, [r['board_1'], r['board_2']], r['solution'], r['name'], stars_per_unit=STARS)
            try:
                solved, score, tier = scorer.solve(puzzle)
            except Exception as e:  # a scorer logic bug: log it, drop the row
                with open(errlog, 'a') as f:
                    f.write(f"{r['board_1']},{r['board_2']},{r['solution']}: {e!r}\n")
                continue
            scored.append({'name': f'puzzle_{next_id}_{name}', 'N': N, 'board_1': r['board_1'],
                           'board_2': r['board_2'], 'solution': r['solution'],
                           'score': score, 'tier': tier, 'is_solved': solved})
            next_id += 1
        if scored:
            new_counts = in_band_counts(scored, bands)
            for t in SHARE:
                new_have[t] += new_counts[t]
            new_file = not os.path.exists(path)
            with open(path, 'a', newline='') as f:
                w = csv.DictWriter(f, fieldnames=FIELDS)
                if new_file:
                    w.writeheader()
                w.writerows(scored)
        elapsed_min = (time.time() - t0) / 60
        status = {}
        for t in SHARE:
            got = have[t] + new_have[t]
            if got >= tgt[t]:
                status[t] = 'full'
            elif elapsed_min >= floor_min and (new_have[t] == 0 or
                                               elapsed_min * (1 + (tgt[t] - got) / new_have[t]) > cap_min):
                status[t] = 'hopeless'
            else:
                status[t] = 'open'
        if all(s != 'open' for s in status.values()):
            reason = 'all tiers full' if all(s == 'full' for s in status.values()) else 'rest hopeless'
            break
        if elapsed_min >= cap_min:
            reason = 'cap'
            break
        if time.time() >= deadline:
            reason = 'deadline'
            break
    final = read_rows(path)
    if final:
        write_sorted(path, final)
    rec = {'name': fname, 'target': target, 'reason': reason, 'minutes': round((time.time() - t0) / 60, 1),
           'rows': len(final), 'in_band': in_band_counts(final, bands), 'status': status,
           'pairs_this_run': consumed, 'finished': time.strftime('%Y-%m-%d %H:%M:%S')}
    with open(os.path.join(outdir, 'progress.jsonl'), 'a') as f:
        f.write(json.dumps(rec) + '\n')
    return rec


def cmd_run(a):
    os.makedirs(a.outdir, exist_ok=True)
    names = a.only.split(',') if a.only else list(COMBOS)
    bad = [n for n in names if n not in COMBOS]
    if bad:
        sys.exit(f'unknown combo(s): {bad}')
    bands = load_bands()
    needs = None
    shards = {}
    if a.needs:     # csv from `sym9_book.py needs --write`: name,Beginner,Medium,Hard,Expert (absolute in-band targets)
        needs = {}
        with open(a.needs, newline='') as f:
            for r in csv.DictReader(f):
                needs[r['name']] = {t: int(r[t]) for t in SHARE if r.get(t, '').strip()}
                shards[r['name']] = int(r.get('shards') or 1)
        names = [n for n in names if n in needs]
        todo = []
        for n in names:     # drop files that already meet every chased tier
            have = in_band_counts(read_rows(os.path.join(a.outdir, f'{n}.csv')), bands)
            if any(have[t] < v for t, v in needs[n].items()):
                todo.append(n)
        print(f'--needs {a.needs}: {len(todo)} of {len(names)} files still short', flush=True)
        names = todo
    deadline = time.time() + a.deadline_hours * 3600
    seed = a.seed if a.seed is not None else random.SystemRandom().randrange(2 ** 32)
    print(f'target={a.target} workers={a.workers} deadline={time.strftime("%H:%M", time.localtime(deadline))} '
          f'bands={bands} seed={seed} combos={len(names)}', flush=True)
    tasks = []
    for n in combo_order(names):
        k_total = shards.get(n, 1) if a.shards is None else a.shards
        for k in range(k_total):
            tasks.append((n, a.target, a.outdir, bands, deadline, a.floor_min, a.cap_min, a.chunk_seconds, seed,
                          needs[n] if needs else None, (k, k_total) if k_total > 1 else None))
    if any(t[-1] for t in tasks):
        print(f'{len(tasks)} tasks (sharded files write <name>.shard<k>.csv; run `gen_sym9.py merge` afterwards)', flush=True)
    if a.dry_run:
        for t in tasks:
            print('would run', t[0], 'shard' if t[-1] else '', t[-1] or '', 'needs' if t[-2] else '')
        return
    with mp.Pool(a.workers, maxtasksperchild=1) as pool:
        for rec in pool.imap_unordered(run_combo, tasks):
            print(f"{rec['finished']} {rec['name']:>4s} {rec['reason']:<14s} {rec['minutes']:>6.1f} min  "
                  f"rows={rec['rows']:<5d} in_band={rec['in_band']}", flush=True)
    print('run finished', flush=True)


def cmd_merge(a):
    """Fold <name>.shard<k>.csv files into <name>.csv (deduplicated incl. rotations/reflections), sorted; remove the shards."""
    from puzzle_deduper import PuzzleDeduper
    import glob
    names = sorted({os.path.basename(p).split('.shard')[0] for p in glob.glob(os.path.join(a.outdir, '*.shard*.csv'))})
    for n in names:
        live = []
        for lk in glob.glob(os.path.join(a.outdir, f'.run.{n}.shard*')):
            try:
                if _pid_alive(int(open(lk).read().strip())):
                    live.append(os.path.basename(lk))
            except (ValueError, OSError):
                pass
        if live:
            print(f'{n}: skipped, shards still running ({", ".join(live)})')
            continue
        main = os.path.join(a.outdir, f'{n}.csv')
        shard_files = sorted(glob.glob(os.path.join(a.outdir, f'{n}.shard*.csv')))
        rows = read_rows(main)
        d = PuzzleDeduper()
        for r in rows:
            d.register([r['board_1'], r['board_2']], N)
        added = dropped = 0
        for sf in shard_files:
            for r in read_rows(sf):
                if d.is_duplicate([r['board_1'], r['board_2']], N):
                    dropped += 1
                    continue
                d.register([r['board_1'], r['board_2']], N)
                rows.append(r)
                added += 1
        write_sorted(main, rows)
        for sf in shard_files:
            os.remove(sf)
        for el in glob.glob(os.path.join(a.outdir, f'{n}.shard*.errors.log')):
            os.replace(el, os.path.join(a.outdir, f'{n}.errors.log'))
        print(f'{n}: merged {len(shard_files)} shard(s): +{added} rows ({dropped} duplicates dropped) -> {len(rows)} rows')


def cmd_finalize(a):
    for fn in sorted(os.listdir(a.outdir)):
        if fn.endswith('.csv') and fn[:-4] in COMBOS:
            p = os.path.join(a.outdir, fn)
            rows = read_rows(p)
            if rows:
                write_sorted(p, rows)
                print('sorted', fn, len(rows))


def cmd_report(a):
    bands = load_bands()
    tgt = {t: math.ceil(SHARE[t] * a.target) for t in SHARE}
    print(f'in-band count / target {tgt}   (bands {bands})')
    print(f"{'name':5s} {'rows':>5s} " + ' '.join(f'{t[:3]:>9s}' for t in SHARE) + '   other tiers (any score)')
    for n in COMBOS:
        try:
            rows = read_rows(os.path.join(a.outdir, f'{n}.csv'))
        except ValueError as e:
            print(f'{n:5s}  BAD FILE: {e}')
            continue
        if not rows:
            print(f'{n:5s} {0:5d}   (no file)')
            continue
        c = in_band_counts(rows, bands)
        other = {}
        for r in rows:
            other[r['tier']] = other.get(r['tier'], 0) + 1
        print(f'{n:5s} {len(rows):5d} ' + ' '.join(f'{c[t]:4d}/{tgt[t]:<4d}' for t in SHARE) +
              '   ' + ' '.join(f'{t[:3]}={other[t]}' for t in other if t not in SHARE))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest='cmd', required=True)
    r = sub.add_parser('run')
    r.add_argument('--target', type=int, default=400)
    r.add_argument('--workers', type=int, default=8)
    r.add_argument('--deadline-hours', type=float, default=10.0)
    r.add_argument('--floor-min', type=float, default=30.0)
    r.add_argument('--cap-min', type=float, default=180.0)
    r.add_argument('--chunk-seconds', type=float, default=240.0)
    r.add_argument('--only')
    r.add_argument('--dry-run', action='store_true', help='list the tasks and exit')
    r.add_argument('--shards', type=int, help='run every file as this many independent shards (default: the needs csv\'s shards column, else 1)')
    r.add_argument('--needs', help='csv of per-file absolute in-band targets (sym9_book.py needs --write); overrides --target')
    r.add_argument('--seed', type=int)
    r.add_argument('--outdir', default=DEFAULT_OUT)
    r.set_defaults(fn=cmd_run)
    m = sub.add_parser('merge')
    m.add_argument('--outdir', default=DEFAULT_OUT)
    m.set_defaults(fn=cmd_merge)
    f = sub.add_parser('finalize')
    f.add_argument('--outdir', default=DEFAULT_OUT)
    f.set_defaults(fn=cmd_finalize)
    q = sub.add_parser('report')
    q.add_argument('--target', type=int, default=400)
    q.add_argument('--outdir', default=DEFAULT_OUT)
    q.set_defaults(fn=cmd_report)
    a = p.parse_args()
    a.fn(a)


if __name__ == '__main__':
    main()
