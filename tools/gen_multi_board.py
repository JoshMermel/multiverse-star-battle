#!/usr/bin/env python3
"""
gen_multi_board.py <pool.csv> <n> <stars> <small_region_frac> <hours> [workers] [chunk_seconds] [--boards B] [--star-budget S]

Time-boxed growth of a multi-board library pool (e.g. tools/library/three_board/<name>.csv; --boards defaults to 3): repeatedly runs
SolutionFirstPairComparator(board_count=B) on <workers> processes for one chunk, scores the chunk, drops
duplicates (rotation/reflection/relabel, against the whole pool), and appends the rest to the pool, until
<hours> of wall time are used. Every board is required: the comparator only emits a group when the boards
share exactly one solution and every proper subset of the boards is still ambiguous.
--star-budget S: CP-SAT seconds for the shared random star placement (default: the 15 s library default; use 1 at 17x17).

small_region_wmax is fixed at 0.10 when frac > 0 (same as the mono defaults); frac 0 is fully unbiased.
Logs one line per chunk with the tier mix it added. Safe to stop and rerun (the pool is appended chunk by chunk).
"""
import csv, os, random, subprocess, sys, tempfile, time
from collections import Counter
from concurrent.futures import ProcessPoolExecutor

TOOLS = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, TOOLS)
csv.field_size_limit(10**9)
PY = os.path.join(TOOLS, "venv", "bin", "python")
BOARDS = 3          # set from --boards in main()
FIELDS = []


def _worker(job):
    n, stars, frac, secs, seed, boards, star_budget = job
    random.seed(seed)
    import io, contextlib
    from solution_first_pair_comparator import SolutionFirstPairComparator
    rows = []
    comp = SolutionFirstPairComparator(
        n, rows, board_count=boards, stars_per_unit=stars, size_variation=0.0,
        small_region_frac=frac, small_region_weight=0.02,
        small_region_weight_max=(0.10 if frac > 0 else None),
        star_time_limit=star_budget)
    t0 = time.time()
    att = 0
    with contextlib.redirect_stdout(io.StringIO()):
        while time.time() - t0 < secs:
            comp._next_pair()
            att += 1
    return rows, att


def main():
    global BOARDS, FIELDS
    argv = sys.argv[1:]
    opts = {"--boards": 3, "--star-budget": None}
    for o in list(opts):
        if o in argv:
            j = argv.index(o)
            opts[o] = float(argv[j + 1]) if o == "--star-budget" else int(argv[j + 1])
            del argv[j:j + 2]
    BOARDS, star_budget = opts["--boards"], opts["--star-budget"]
    FIELDS = ["name", "N"] + [f"board_{i + 1}" for i in range(BOARDS)] + ["solution", "score", "tier", "is_solved"]
    pool, n, stars, frac, hours = argv[0], int(argv[1]), int(argv[2]), float(argv[3]), float(argv[4])
    workers = int(argv[5]) if len(argv) > 5 else 10
    chunk = float(argv[6]) if len(argv) > 6 else 600
    pool = os.path.join(TOOLS, "library", pool) if not os.path.isabs(pool) else pool
    os.makedirs(os.path.dirname(pool), exist_ok=True)
    from puzzle_deduper import PuzzleDeduper
    ded = PuzzleDeduper()
    next_id = 1
    if os.path.exists(pool):
        with open(pool, newline="") as f:
            for r in csv.DictReader(f):
                ded.register([r[f"board_{i + 1}"] for i in range(BOARDS)], int(r["N"]))
                next_id += 1
    else:
        with open(pool, "w", newline="") as f:
            csv.DictWriter(f, fieldnames=FIELDS, lineterminator="\n").writeheader()
    t_end = time.time() + hours * 3600
    total = Counter()
    print(f"[{time.strftime('%H:%M:%S')}] {os.path.basename(pool)} n={n} stars={stars} boards={BOARDS} frac={frac} budget={star_budget} for {hours}h "
          f"(pool starts at {next_id - 1} rows)", flush=True)
    while time.time() < t_end:
        secs = min(chunk, t_end - time.time())
        if secs < 30:
            break
        t0 = time.time()
        seed0 = int(time.time()) * 100
        try:
            with ProcessPoolExecutor(workers) as ex:
                res = list(ex.map(_worker, [(n, stars, frac, secs, seed0 + i, BOARDS, star_budget) for i in range(workers)]))
            new = [r for rows, _ in res for r in rows]
            att = sum(a for _, a in res)
            tg = time.time() - t0
            if not new:
                print(f"[{time.strftime('%H:%M:%S')}] chunk produced nothing ({att} attempts)", flush=True)
                continue
            with tempfile.TemporaryDirectory() as td:
                raw, scored = os.path.join(td, "raw.csv"), os.path.join(td, "scored.csv")
                with open(raw, "w", newline="") as f:
                    w = csv.DictWriter(f, fieldnames=["name", "N"] + FIELDS[2:2 + BOARDS] + ["solution"], lineterminator="\n")
                    w.writeheader()
                    for i, r in enumerate(new):
                        w.writerow({"name": f"raw_{i}", "N": r["N"], **{c: r[c] for c in FIELDS[2:2 + BOARDS]}, "solution": r["solution"]})
                subprocess.run([PY, os.path.join(TOOLS, "gen_puzzles.py"), "score", "--skip-dedup",
                                "--input", raw, "--output", scored], check=True, cwd=TOOLS,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                with open(scored, newline="") as f:
                    srows = list(csv.DictReader(f))
            added, tiers = [], Counter()
            for r in srows:
                bs = [r[f"board_{i + 1}"] for i in range(BOARDS)]
                if ded.is_duplicate(bs, int(r["N"])):
                    continue
                ded.register(bs, int(r["N"]))
                r["name"] = f"puzzle_{next_id}"
                next_id += 1
                added.append({k: r[k] for k in FIELDS})
                tiers[r["tier"]] += 1
            with open(pool, "a", newline="") as f:
                csv.DictWriter(f, fieldnames=FIELDS, lineterminator="\n").writerows(added)
            total.update(tiers)
            print(f"[{time.strftime('%H:%M:%S')}] chunk: {len(new)} generated / {att} attempts in {tg:.0f}s, "
                  f"scored+appended in {time.time() - t0 - tg:.0f}s, {len(added)} new "
                  f"{dict(tiers)} | run total {dict(total)} | pool {next_id - 1}", flush=True)
        except Exception as e:  # keep the overnight run going
            print(f"[{time.strftime('%H:%M:%S')}] chunk FAILED: {e!r}", flush=True)
            time.sleep(5)
    print(f"[{time.strftime('%H:%M:%S')}] DONE {os.path.basename(pool)}: run total {dict(total)} | pool {next_id - 1}", flush=True)


if __name__ == "__main__":
    main()
