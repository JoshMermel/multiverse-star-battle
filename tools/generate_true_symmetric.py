"""
generate_true_symmetric.py

Production generator for genuinely self-similar (not complement) regionless
puzzles: rot_180, diagonal reflection, or translation of a half-board
(optionally itself rot_180-symmetric). See scope_true_symmetric.py for the
exploration this grew out of and the calibrated yield rates per
(symmetry, tier) combination.

Runs until every requested tier target is met (or max_attempts is spent),
appends to <output_csv> (creates with header if missing, seeds dedup from
whatever's already there). A tier with target 0 is still recorded if found
along the way (free bonus, no target chasing).

Usage:
    python3 generate_true_symmetric.py <n> <stars> <type:rot180|diag|translate|translate_rot180half> <output_csv> <max_attempts> [tier=count ...]

Example:
    python3 generate_true_symmetric.py 8 1 rot180 out.csv 2000000 Beginner=150 Hard=150 Grandmaster=2
"""
import csv
import os
import random
import sys
import time
from collections import Counter
from concurrent.futures import ProcessPoolExecutor

from board_solver import get_solutions_capped
from board_utils import VOID_CHAR, ALPHABET, canonical_relabel, get_transformation_maps
from puzzle_deduper import PuzzleDeduper
from scorer import StarBattlePuzzle, CompositeScorer

TIER_ORDER = ["Beginner", "Medium", "Hard", "Symmetry", "Expert", "Grandmaster", "UNSOLVED"]
SUFFIX = {
    "rot180": "_180",
    "rot90": "_90",
    "diag": "_diag",
    "translate": "_t",
    "translate_rot180half": "_t180",
}


def rotate180(i, n):
    r, c = divmod(i, n)
    return (n - 1 - r) * n + (n - 1 - c)


def diagonal(i, n):
    r, c = divmod(i, n)
    return c * n + r


def rotate90(i, n):
    r, c = divmod(i, n)
    return c * n + (n - 1 - r)


def make_identity_symmetric_mask(n, transform_fn):
    """Orbit construction for a genuine rigid-isometry transform (any
    order -- fixed point, 2-cell pair, or a full 4-cycle for rot90 on even
    n): every cell in an orbit gets the SAME free bit (identity symmetry,
    not complement)."""
    n2 = n * n
    assigned = [None] * n2
    seen = set()
    orbits = []
    for i in range(n2):
        if i in seen:
            continue
        orbit = [i]
        j = transform_fn(i, n)
        while j != i:
            orbit.append(j)
            j = transform_fn(j, n)
        for cell in orbit:
            seen.add(cell)
        orbits.append(orbit)
    for orbit in orbits:
        val = VOID_CHAR if random.random() < 0.5 else 0
        for cell in orbit:
            assigned[cell] = val
    return assigned


def translate_num_blocks(n):
    """n even -> 2 (the original half-split). n odd has no exact half, so
    fall back to its smallest odd factor (9 -> 3, 15 -> 3, 25 -> 5...) so
    the board still splits into equal-height blocks tiled identically. A
    prime n degenerates to n blocks of 1 row each (every row identical) --
    not useful, but not this task's concern right now."""
    if n % 2 == 0:
        return 2
    d = 3
    while d <= n:
        if n % d == 0:
            return d
        d += 2
    return n


def make_translated_mask(n, num_blocks, half_is_rot180):
    assert n % num_blocks == 0, f"n={n} not divisible by num_blocks={num_blocks}"
    block_rows = n // num_blocks
    block_cells = block_rows * n
    if half_is_rot180:
        block = [None] * block_cells
        seen = set()
        for i in range(block_cells):
            if i in seen:
                continue
            j = block_cells - 1 - i
            seen.add(i)
            seen.add(j)
            val = VOID_CHAR if random.random() < 0.5 else 0
            block[i] = val
            block[j] = val
    else:
        block = [VOID_CHAR if random.random() < 0.5 else 0 for _ in range(block_cells)]
    return block * num_blocks


def make_mask(n, sym_type):
    if sym_type == "rot180":
        return make_identity_symmetric_mask(n, rotate180)
    if sym_type == "rot90":
        return make_identity_symmetric_mask(n, rotate90)
    if sym_type == "diag":
        return make_identity_symmetric_mask(n, diagonal)
    if sym_type == "translate":
        return make_translated_mask(n, translate_num_blocks(n), half_is_rot180=False)
    if sym_type == "translate_rot180half":
        return make_translated_mask(n, translate_num_blocks(n), half_is_rot180=True)
    raise ValueError(f"unknown sym_type {sym_type!r}")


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
    worker_id, n, stars, sym_type, targets, max_attempts, seed_boards, progress_every = args
    deduper = PuzzleDeduper()
    for b in seed_boards:
        deduper.register([b], n)

    buckets = {tier: [] for tier in TIER_ORDER}
    attempts = 0
    t0 = time.time()

    def satisfied():
        return all(len(buckets[t]) >= c for t, c in targets.items())

    while not satisfied() and attempts < max_attempts:
        attempts += 1
        grid = make_mask(n, sym_type)
        board_str = "".join(VOID_CHAR if v == VOID_CHAR else ALPHABET[v] for v in grid)
        sol = get_solutions_capped(board_str, n, cap=2, stars_per_unit=stars, time_limit_seconds=5.0)
        if sol is None or len(sol) != 1:
            continue
        solution = next(iter(sol))
        p = StarBattlePuzzle(n=n, boards=[board_str], solution_str=solution, name="x", stars_per_unit=stars)
        solved, score, tier = CompositeScorer(verbose=False).solve(p)
        bucket_key = tier if solved else "UNSOLVED"
        if bucket_key not in targets:
            continue  # not a tier we want -- discard, don't hoard as bonus
        if len(buckets[bucket_key]) >= targets[bucket_key]:
            continue  # already have enough of this one
        oriented, oriented_sol = _randomize_orientation(board_str, solution, n)
        canon = canonical_relabel(oriented)
        if deduper.is_duplicate([canon], n):
            continue
        deduper.register([canon], n)
        buckets[bucket_key].append((oriented, oriented_sol, score))

        if attempts % progress_every == 0:
            elapsed = time.time() - t0
            status = ", ".join(f"{t}={len(buckets[t])}/{c}" for t, c in targets.items())
            print(f"  [w{worker_id}/{sym_type}] attempts={attempts} ({elapsed:.0f}s): {status}", flush=True)

    elapsed = time.time() - t0
    print(f"  [w{worker_id}/{sym_type}] {'done' if satisfied() else 'stopped (max_attempts)'}: "
          f"{attempts} attempts in {elapsed:.0f}s, "
          + ", ".join(f"{t}={len(buckets[t])}" for t in TIER_ORDER if buckets[t]), flush=True)
    return buckets


def main():
    n = int(sys.argv[1])
    stars = int(sys.argv[2])
    sym_type = sys.argv[3]
    output_csv = sys.argv[4]
    max_attempts_total = int(sys.argv[5])
    targets = {}
    for arg in sys.argv[6:]:
        tier, count = arg.split("=")
        targets[tier] = int(count)

    existing_rows = []
    if os.path.exists(output_csv):
        with open(output_csv, newline="") as f:
            existing_rows = list(csv.DictReader(f))
    seed_boards = [r["board_1"] for r in existing_rows]
    print(f"{output_csv}: {len(existing_rows)} existing rows (seeding dedup); targets={targets}", flush=True)

    num_workers = os.cpu_count() or 1
    per_worker_targets = {t: -(-c // num_workers) for t, c in targets.items()}
    per_worker_max_attempts = -(-max_attempts_total // num_workers)
    print(f"sym_type={sym_type} n={n} stars={stars}: {num_workers} workers x {per_worker_targets} each, "
          f"max_attempts={max_attempts_total} ({per_worker_max_attempts}/worker)", flush=True)

    worker_args = [
        (i, n, stars, sym_type, per_worker_targets, per_worker_max_attempts, seed_boards, 20000)
        for i in range(num_workers)
    ]
    t0 = time.time()
    with ProcessPoolExecutor(max_workers=num_workers) as pool:
        results = list(pool.map(_worker, worker_args))
    elapsed = time.time() - t0

    merged = {tier: [] for tier in TIER_ORDER}
    for r in results:
        for tier, entries in r.items():
            merged[tier].extend(entries)

    final_deduper = PuzzleDeduper()
    for b in seed_boards:
        final_deduper.register([b], n)
    new_rows = []
    dupes_dropped = 0
    for tier, entries in merged.items():
        for board_str, solution, score in entries:
            if final_deduper.is_duplicate([board_str], n):
                dupes_dropped += 1
                continue
            final_deduper.register([board_str], n)
            new_rows.append((board_str, solution, score, tier))

    counts = Counter(r[3] for r in new_rows)
    print(f"Collected {sum(len(v) for v in merged.values())} raw, {len(new_rows)} after cross-worker "
          f"dedup (dropped {dupes_dropped}) in {elapsed:.0f}s: {dict(counts)}", flush=True)

    all_rows = [
        (r["board_1"], r["solution"], float(r["score"]), r["tier"], r.get("symmetry", "?"))
        for r in existing_rows
    ]
    all_rows.extend((b, s, sc, tier, sym_type) for b, s, sc, tier in new_rows)

    tier_rank = {t: i for i, t in enumerate(TIER_ORDER)}
    all_rows.sort(key=lambda r: (tier_rank.get(r[3], len(TIER_ORDER)), r[2]))

    with open(output_csv, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["name", "N", "board_1", "solution", "score", "tier", "is_solved", "symmetry"])
        for i, (board_str, solution, score, tier, symmetry) in enumerate(all_rows, start=1):
            suffix = SUFFIX.get(symmetry, f"_{symmetry}")
            writer.writerow([f"puzzle_{i}{suffix}", n, board_str, solution, score, tier, True, symmetry])

    final_counts = Counter(r[3] for r in all_rows)
    print(f"Wrote {len(all_rows)} rows -> {output_csv}: {dict(final_counts)}", flush=True)


if __name__ == "__main__":
    main()
