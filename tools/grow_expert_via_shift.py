"""
grow_expert_via_shift.py

One-off script (sibling to grow_expert_tier.py, mirrors its CLI/structure)
that grows a library file's Expert-tier-in-range bucket via density-
preserving void SHIFTS of existing Expert seeds, instead of full
maximal-void carves. See prototype_void_shift.py / prototype_void_shift2.py
for the exploration behind this: a single get_solutions_capped(cap=2) check
per attempt, instead of walking a whole ~n^2-step carve, gives a dramatically
cheaper cost-per-hit at 17x17 scale (measured: K=1 ~1.5s/hit, K=4 ~5.9s/hit,
vs. minutes+ for a full carve) -- at the cost of each shift only exploring a
small neighborhood of its seed, so K (simultaneous void<->nonvoid swaps per
attempt) trades diversity (Hamming distance from the seed) against yield.

Each worker maintains its OWN growing seed pool: it starts from every
existing Expert-tier row, and every new Expert-in-range hit it finds gets
added back as a seed too -- so later shifts in a long-running worker
increasingly explore neighborhoods of freshly-found puzzles, not just the
original fixed seed set, pushing coverage further over time rather than
clustering everything within one shift-radius of a small fixed pool.

Usage:
    python3 grow_expert_via_shift.py <path> <n> <stars> <target> <score_min> <score_max> <k> [max_attempts]
"""
import csv
import os
import random
import sys
import time
from concurrent.futures import ProcessPoolExecutor

from board_solver import get_solutions_capped
from board_utils import VOID_CHAR, ALPHABET, canonical_relabel, get_transformation_maps
from puzzle_deduper import PuzzleDeduper
from scorer import StarBattlePuzzle, CompositeScorer

TIER_ORDER = ["Beginner", "Medium", "Hard", "Symmetry", "Expert", "Grandmaster", "UNSOLVED"]


def shift_k(board_str, n, k):
    grid = list(board_str)
    for _ in range(k):
        void_cells = [i for i, c in enumerate(grid) if c == VOID_CHAR]
        nonvoid_cells = [i for i, c in enumerate(grid) if c != VOID_CHAR]
        if not void_cells or not nonvoid_cells:
            break
        a = random.choice(void_cells)
        b = random.choice(nonvoid_cells)
        grid[a] = grid[b]
        grid[b] = VOID_CHAR
    return "".join(grid)


def _apply_transform(board_str, forward_map, n):
    result = [""] * (n * n)
    for i, ch in enumerate(board_str):
        result[forward_map[i]] = ch
    return "".join(result)


def _randomize_orientation(board_str, solution, n):
    forward_map, _ = random.choice(get_transformation_maps(n))
    new_board = _apply_transform(board_str, forward_map, n)
    sol_list = ["."] * (n * n)
    for i, ch in enumerate(solution):
        if ch == 'x':
            sol_list[forward_map[i]] = 'x'
    return new_board, "".join(sol_list)


def _worker(args):
    worker_id, n, stars, needed, max_attempts, seed_boards, expert_boards, k, score_min, score_max, progress_every = args
    deduper = PuzzleDeduper()
    for b in seed_boards:
        deduper.register([b], n)

    seed_pool = list(expert_boards)  # grows as we find new hits
    found = []
    t0 = time.time()
    attempts = 0

    while len(found) < needed and attempts < max_attempts:
        attempts += 1
        seed = random.choice(seed_pool)
        shifted = shift_k(seed, n, k)
        sol = get_solutions_capped(shifted, n, cap=2, stars_per_unit=stars, time_limit_seconds=8.0)
        if sol is None or len(sol) != 1:
            continue
        solution = next(iter(sol))
        p = StarBattlePuzzle(n=n, boards=[shifted], solution_str=solution, name="shift", stars_per_unit=stars)
        solved, score, tier = CompositeScorer(verbose=False).solve(p)
        if not (solved and tier == "Expert" and score_min <= score <= score_max):
            continue
        oriented, oriented_sol = _randomize_orientation(shifted, solution, n)
        canon = canonical_relabel(oriented)
        if deduper.is_duplicate([canon], n):
            continue
        deduper.register([canon], n)
        found.append((canon, oriented_sol, score))
        seed_pool.append(shifted)  # grow the frontier (pre-reorientation form is fine as a seed)

        if attempts % progress_every == 0 or len(found) == needed:
            elapsed = time.time() - t0
            print(f"  [w{worker_id}] attempts={attempts} ({elapsed:.0f}s): found={len(found)}/{needed} "
                  f"(seed_pool={len(seed_pool)})", flush=True)

    elapsed = time.time() - t0
    print(f"  [w{worker_id}] {'done' if len(found) >= needed else 'stopped (max_attempts)'}: "
          f"{attempts} attempts in {elapsed:.0f}s, found={len(found)}", flush=True)
    return found


def main():
    path = sys.argv[1]
    n = int(sys.argv[2])
    stars = int(sys.argv[3])
    target = int(sys.argv[4])
    score_min = float(sys.argv[5])
    score_max = float(sys.argv[6])
    k = int(sys.argv[7])
    max_attempts_total = int(sys.argv[8]) if len(sys.argv) > 8 else 2000000

    with open(path, newline="") as f:
        rows = list(csv.DictReader(f))
    print(f"{path}: {len(rows)} rows loaded", flush=True)

    current_in_range = [
        r for r in rows if r["tier"] == "Expert" and score_min <= float(r["score"]) <= score_max
    ]
    additional_needed = target - len(current_in_range)
    print(f"Expert in [{score_min},{score_max}]: {len(current_in_range)} current, target {target}, "
          f"need {additional_needed} more (k={k})", flush=True)
    if additional_needed <= 0:
        print("Nothing to do.", flush=True)
        return

    seed_boards = [r["board_1"] for r in rows]
    expert_boards = [r["board_1"] for r in rows if r["tier"] == "Expert"]

    num_workers = os.cpu_count() or 1
    per_worker_needed = -(-additional_needed // num_workers)
    per_worker_max_attempts = -(-max_attempts_total // num_workers)
    print(f"{num_workers} workers x {per_worker_needed} each, max_attempts={max_attempts_total} "
          f"({per_worker_max_attempts}/worker), seed pool={len(expert_boards)}", flush=True)

    worker_args = [
        (i, n, stars, per_worker_needed, per_worker_max_attempts, seed_boards, expert_boards,
         k, score_min, score_max, 500)
        for i in range(num_workers)
    ]
    t0 = time.time()
    with ProcessPoolExecutor(max_workers=num_workers) as pool:
        results = list(pool.map(_worker, worker_args))
    elapsed = time.time() - t0

    merged = [item for r in results for item in r]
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
