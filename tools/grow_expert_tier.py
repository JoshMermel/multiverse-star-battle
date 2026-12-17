"""
grow_expert_tier.py

One-off script (not a general CLI, mirrors the ad-hoc rebuild done in commit
6c29bc4 for 6x6/8x8) to grow ONE book's Expert-tier bucket by generating
additional fresh Expert-tier puzzles and appending them, WITHOUT touching
any other tier already in the book.

Loads <path>, seeds a PuzzleDeduper with EVERY existing row (not just
Expert -- avoids regenerating a near-duplicate of any kept puzzle,
Beginner/Hard/Grandmaster included, matching 6c29bc4's approach), then runs
RegionlessGenerator.generate_tier_ladder() across worker processes until
`target - current_count_in_range` new, deduped Expert-tier puzzles WHOSE
SCORE FALLS IN [score_min, score_max] are collected -- a plain Expert-tier
hit outside that range doesn't count towards the target and is discarded,
since Expert on its own spans a much wider score range than any one target
band. Existing rows are all kept as-is; the new Expert puzzles are appended
to the Expert block and everything is re-sorted by (tier rank, score)
before being rewritten -- same shape the book builder
(build_books.py, from tools/books/*.toml) produces.

Path defaults to data/<n>x<n>_regionless.csv but should almost always be
overridden via GROW_PATH_OVERRIDE to point at
tools/library/regionless/<n>x<n>.csv instead -- see the
data-vs-library-regionless-scope memory for why data/ needs the user's own
book-curation logic, not a one-off top-up.

Usage:
    python3 grow_expert_tier.py <n> <stars_per_unit> <target_count> <score_min> <score_max> [max_runs]
"""
import csv
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor

from board_utils import canonical_relabel, get_transformation_maps
from puzzle_deduper import PuzzleDeduper
from regionless_generator import RegionlessGenerator

DATA_DIR = "../data"
TIER_ORDER = ["Beginner", "Medium", "Hard", "Symmetry", "Expert", "Grandmaster", "UNSOLVED"]


def _apply_transform(board_str, forward_map, n):
    result = [""] * (n * n)
    for i, ch in enumerate(board_str):
        result[forward_map[i]] = ch
    return "".join(result)


def _randomize_orientation(board_str, solution, n):
    forward_map, _ = __import__("random").choice(get_transformation_maps(n))
    new_board = _apply_transform(board_str, forward_map, n)
    sol_list = ["."] * (n * n)
    for i, ch in enumerate(solution):
        if ch == 'x':
            sol_list[forward_map[i]] = 'x'
    return new_board, "".join(sol_list)


def _worker(args):
    worker_id, n, stars, needed, max_runs, seed_boards, progress_every, score_min, score_max = args
    gen = RegionlessGenerator(n, stars_per_unit=stars)
    deduper = PuzzleDeduper()
    for b in seed_boards:
        deduper.register([b], n)

    found = []
    t0 = time.time()
    runs = 0
    while len(found) < needed and runs < max_runs:
        runs += 1
        ladder = gen.generate_tier_ladder()
        if not ladder or "Expert" not in ladder:
            continue
        board_str, solution, score = ladder["Expert"]
        if not (score_min <= score <= score_max):
            continue
        board_str, solution = _randomize_orientation(board_str, solution, n)
        board_str = canonical_relabel(board_str)
        if deduper.is_duplicate([board_str], n):
            continue
        deduper.register([board_str], n)
        found.append((board_str, solution, score))

        if runs % progress_every == 0:
            elapsed = time.time() - t0
            print(f"  [w{worker_id}] runs={runs} ({elapsed:.0f}s): found={len(found)}/{needed}", flush=True)

    elapsed = time.time() - t0
    print(f"  [w{worker_id}] {'done' if len(found) >= needed else 'stopped (max_runs)'}: "
          f"{runs} runs in {elapsed:.0f}s, found={len(found)}", flush=True)
    return found


def main():
    n = int(sys.argv[1])
    stars = int(sys.argv[2])
    target = int(sys.argv[3])
    score_min = float(sys.argv[4])
    score_max = float(sys.argv[5])
    max_runs_total = int(sys.argv[6]) if len(sys.argv) > 6 else 200000

    path = os.environ.get("GROW_PATH_OVERRIDE") or f"{DATA_DIR}/{n}x{n}_regionless.csv"
    with open(path, newline="") as f:
        rows = list(csv.DictReader(f))
    print(f"{path}: {len(rows)} rows loaded", flush=True)

    current_in_range = [
        r for r in rows if r["tier"] == "Expert" and score_min <= float(r["score"]) <= score_max
    ]
    additional_needed = target - len(current_in_range)
    print(f"Expert in [{score_min},{score_max}]: {len(current_in_range)} current, target {target}, "
          f"need {additional_needed} more", flush=True)
    if additional_needed <= 0:
        print("Nothing to do.", flush=True)
        return

    seed_boards = [r["board_1"] for r in rows]

    num_workers = os.cpu_count() or 1
    per_worker_needed = -(-additional_needed // num_workers)
    per_worker_max_runs = -(-max_runs_total // num_workers)
    print(f"{num_workers} workers x {per_worker_needed} each, max_runs={max_runs_total} "
          f"({per_worker_max_runs}/worker)", flush=True)

    worker_args = [
        (i, n, stars, per_worker_needed, per_worker_max_runs, seed_boards, 200, score_min, score_max)
        for i in range(num_workers)
    ]
    t0 = time.time()
    with ProcessPoolExecutor(max_workers=num_workers) as pool:
        results = list(pool.map(_worker, worker_args))
    elapsed = time.time() - t0

    merged = [item for r in results for item in r]
    # Final cross-worker dedup pass (each worker only deduped against the
    # seed set + its own finds, not every other worker's finds).
    final_deduper = PuzzleDeduper()
    for b in seed_boards:
        final_deduper.register([b], n)
    new_rows = []
    dupes_dropped = 0
    for board_str, solution, score in merged:
        if final_deduper.is_duplicate([board_str], n):
            dupes_dropped += 1
            continue
        final_deduper.register([board_str], n)
        new_rows.append((board_str, solution, score))

    print(f"Collected {len(merged)} raw, {len(new_rows)} after cross-worker dedup "
          f"(dropped {dupes_dropped}) in {elapsed:.0f}s", flush=True)

    if len(new_rows) < additional_needed:
        print(f"WARNING: only got {len(new_rows)} of {additional_needed} needed -- "
              f"writing what we have, book will be short of target.", flush=True)

    all_rows = [(r["board_1"], r["solution"], float(r["score"]), r["tier"]) for r in rows]
    all_rows.extend((b, s, sc, "Expert") for b, s, sc in new_rows)

    tier_rank = {t: i for i, t in enumerate(TIER_ORDER)}
    all_rows.sort(key=lambda r: (tier_rank.get(r[3], len(TIER_ORDER)), r[2]))

    with open(path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["name", "N", "board_1", "solution", "score", "tier", "is_solved"])
        for i, (board_str, solution, score, tier) in enumerate(all_rows, start=1):
            writer.writerow([f"puzzle_{i}", n, board_str, solution, score, tier, True])

    print(f"Wrote {len(all_rows)} rows -> {path} "
          f"(Expert now {len([r for r in all_rows if r[3] == 'Expert'])})", flush=True)


if __name__ == "__main__":
    main()
