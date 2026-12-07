"""
generate_symmetric_complement.py

Generates regionless puzzles whose void mask is the exact COMPLEMENT of its
own image under a chosen transform: 180-degree rotation, left/right mirror,
90-degree rotation, or translation (bottom half is the bitwise complement
of the top half) -- see the void-shift/symmetric-complement exploration
this session. 180/lr are order-2 transforms: every cell falls into a
2-cell orbit, complement constraint = one free bit per orbit. rot90 is
order 4: complement constraint alternates around each 4-orbit (see
make_rot90_complement_mask). translate isn't a transform-of-cells at all,
just a direct top-half/bottom-half complement (even n only). Masks are
constructed directly per transform, then checked for unique solvability
via CP-SAT.

Runs until BOTH the Beginner and Hard targets are met (whichever is short
keeps the loop going), harvesting whatever Grandmaster/Symmetry/UNSOLVED
turns up along the way as free bonus rows -- no separate search for those,
no cap, just whatever naturally appears. Appends to <output_csv> (creates
with header if missing), seeding dedup from whatever's already in that
file so repeat runs (e.g. once per transform) don't collide. Every write
re-stamps ALL rows' names with a transform suffix (_180/_lr/_90/_t) so the
symmetry type is visible from the name alone, matching the true_symmetric
library convention.

Usage:
    python3 generate_symmetric_complement.py <n> <stars> <transform:180|lr|rot90|translate> <beginner_target> <hard_target> <output_csv> [max_attempts]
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
SUFFIX = {"180": "_180", "lr": "_lr", "rot90": "_90", "translate": "_t"}


def rotate180(i, n):
    r, c = divmod(i, n)
    return (n - 1 - r) * n + (n - 1 - c)


def mirror_lr(i, n):
    r, c = divmod(i, n)
    return r * n + (n - 1 - c)


def rotate90(i, n):
    r, c = divmod(i, n)
    return c * n + (n - 1 - r)


def make_symmetric_mask(n, transform_fn):
    """Pair-based construction for an order-2 transform (180 or mirror_lr):
    every cell falls into a 2-cell orbit, and the complement constraint
    just says the two members hold opposite values -- one free bit/orbit."""
    n2 = n * n
    assigned = [None] * n2
    seen = set()
    orbits = []
    for i in range(n2):
        if i in seen:
            continue
        j = transform_fn(i, n)
        seen.add(i)
        seen.add(j)
        orbits.append((i, j))
    for i, j in orbits:
        if random.random() < 0.5:
            assigned[i] = VOID_CHAR
            assigned[j] = 0
        else:
            assigned[i] = 0
            assigned[j] = VOID_CHAR
    return assigned


def make_rot90_complement_mask(n):
    """rot90 has order 4 (for even n: no fixed points, every orbit size 4),
    so the pair-based trick doesn't apply. Complement constraint around a
    4-cycle i -> phi(i) -> phi^2(i) -> phi^3(i) -> i forces an ALTERNATING
    pattern: val(phi(i))=NOT val(i), val(phi^2(i))=val(i) (since phi^2 =
    rotate180), val(phi^3(i))=NOT val(i) -- consistent all the way around
    (phi^4(i)=i closes with val(i)=val(i), no contradiction). One free bit
    per 4-orbit: i and phi^2(i) share it, phi(i) and phi^3(i) get its
    complement. Verified empirically (scope_rot90_complement.py) at both
    8x8/1star and 10x10/2star: productive, no Expert/Medium tier seen."""
    n2 = n * n
    assigned = [None] * n2
    seen = set()
    for i in range(n2):
        if i in seen:
            continue
        orbit = [i]
        j = rotate90(i, n)
        while j != i:
            orbit.append(j)
            j = rotate90(j, n)
        assert len(orbit) == 4, f"expected 4-orbit for even n, got {len(orbit)}: {orbit}"
        for cell in orbit:
            seen.add(cell)
        base_val = VOID_CHAR if random.random() < 0.5 else 0
        alt_val = 0 if base_val == VOID_CHAR else VOID_CHAR
        assigned[orbit[0]] = base_val
        assigned[orbit[1]] = alt_val
        assigned[orbit[2]] = base_val
        assigned[orbit[3]] = alt_val
    return assigned


def make_translate_complement_mask(n):
    """Complement under translation: the bottom half is the exact bitwise
    complement of the top half (not a repositioned/rotated copy -- just
    flip void<->nonvoid cell-for-cell at the same column). This is only
    well-defined for even n (needs an exact half split); for odd n the
    natural multi-block generalization used for true_symmetric's identity
    translate hits an odd-cycle contradiction here (complement around an
    odd-length cycle is unsatisfiable), so this stays even-n only."""
    assert n % 2 == 0, f"translate-complement needs even n, got {n}"
    half_rows = n // 2
    half_cells = half_rows * n
    top = [VOID_CHAR if random.random() < 0.5 else 0 for _ in range(half_cells)]
    bottom = [0 if v == VOID_CHAR else VOID_CHAR for v in top]
    return top + bottom


def make_complement_mask(n, transform_name):
    if transform_name == "180":
        return make_symmetric_mask(n, rotate180)
    if transform_name == "lr":
        return make_symmetric_mask(n, mirror_lr)
    if transform_name == "rot90":
        return make_rot90_complement_mask(n)
    if transform_name == "translate":
        return make_translate_complement_mask(n)
    raise ValueError(f"unknown transform_name {transform_name!r}")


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
    worker_id, n, stars, transform_name, beginner_needed, hard_needed, max_attempts, seed_boards, progress_every = args
    deduper = PuzzleDeduper()
    for b in seed_boards:
        deduper.register([b], n)

    # Beginner/Hard are the targeted tiers; Grandmaster/Symmetry/UNSOLVED are
    # harvested as free bonus whenever they naturally appear (rot90 can
    # produce Symmetry; Expert/Medium have never appeared for any transform
    # in this family per calibration -- silently skipped if ever seen).
    buckets = {"Beginner": [], "Hard": [], "Grandmaster": [], "Symmetry": [], "UNSOLVED": []}
    attempts = 0
    t0 = time.time()

    def satisfied():
        return len(buckets["Beginner"]) >= beginner_needed and len(buckets["Hard"]) >= hard_needed

    while not satisfied() and attempts < max_attempts:
        attempts += 1
        grid = make_complement_mask(n, transform_name)
        board_str = "".join(VOID_CHAR if v == VOID_CHAR else ALPHABET[v] for v in grid)
        sol = get_solutions_capped(board_str, n, cap=2, stars_per_unit=stars, time_limit_seconds=5.0)
        if sol is None or len(sol) != 1:
            continue
        solution = next(iter(sol))
        p = StarBattlePuzzle(n=n, boards=[board_str], solution_str=solution, name="sym", stars_per_unit=stars)
        solved, score, tier = CompositeScorer(verbose=False).solve(p)
        bucket_key = tier if solved else "UNSOLVED"
        if bucket_key == "Beginner" and len(buckets["Beginner"]) >= beginner_needed:
            continue
        if bucket_key == "Hard" and len(buckets["Hard"]) >= hard_needed:
            continue
        if bucket_key not in buckets:
            continue  # Medium/Expert never appear for this family per calibration; skip if seen anyway
        oriented, oriented_sol = _randomize_orientation(board_str, solution, n)
        canon = canonical_relabel(oriented)
        if deduper.is_duplicate([canon], n):
            continue
        deduper.register([canon], n)
        buckets[bucket_key].append((oriented, oriented_sol, score))

        if attempts % progress_every == 0:
            elapsed = time.time() - t0
            print(f"  [w{worker_id}/{transform_name}] attempts={attempts} ({elapsed:.0f}s): "
                  f"Beginner={len(buckets['Beginner'])}/{beginner_needed} "
                  f"Hard={len(buckets['Hard'])}/{hard_needed} "
                  f"(bonus GM={len(buckets['Grandmaster'])} Symmetry={len(buckets['Symmetry'])} "
                  f"UNSOLVED={len(buckets['UNSOLVED'])})", flush=True)

    elapsed = time.time() - t0
    print(f"  [w{worker_id}/{transform_name}] {'done' if satisfied() else 'stopped (max_attempts)'}: "
          f"{attempts} attempts in {elapsed:.0f}s, "
          f"Beginner={len(buckets['Beginner'])} Hard={len(buckets['Hard'])} "
          f"GM={len(buckets['Grandmaster'])} UNSOLVED={len(buckets['UNSOLVED'])}", flush=True)
    return buckets


def main():
    n = int(sys.argv[1])
    stars = int(sys.argv[2])
    transform_name = sys.argv[3]
    assert transform_name in ("180", "lr", "rot90", "translate")
    beginner_target = int(sys.argv[4])
    hard_target = int(sys.argv[5])
    output_csv = sys.argv[6]
    max_attempts_total = int(sys.argv[7]) if len(sys.argv) > 7 else 5000000

    existing_rows = []
    if os.path.exists(output_csv):
        with open(output_csv, newline="") as f:
            existing_rows = list(csv.DictReader(f))
    seed_boards = [r["board_1"] for r in existing_rows]
    print(f"{output_csv}: {len(existing_rows)} existing rows (seeding dedup)", flush=True)

    num_workers = os.cpu_count() or 1
    per_worker_beginner = -(-beginner_target // num_workers)
    per_worker_hard = -(-hard_target // num_workers)
    per_worker_max_attempts = -(-max_attempts_total // num_workers)
    print(f"transform={transform_name} n={n} stars={stars}: {num_workers} workers x "
          f"(Beginner={per_worker_beginner}, Hard={per_worker_hard}) each, "
          f"max_attempts={max_attempts_total} ({per_worker_max_attempts}/worker)", flush=True)

    worker_args = [
        (i, n, stars, transform_name, per_worker_beginner, per_worker_hard, per_worker_max_attempts,
         seed_boards, 20000)
        for i in range(num_workers)
    ]
    t0 = time.time()
    with ProcessPoolExecutor(max_workers=num_workers) as pool:
        results = list(pool.map(_worker, worker_args))
    elapsed = time.time() - t0

    merged = {"Beginner": [], "Hard": [], "Grandmaster": [], "Symmetry": [], "UNSOLVED": []}
    for r in results:
        for k, v in r.items():
            merged[k].extend(v)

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
    all_rows.extend((b, s, sc, tier, transform_name) for b, s, sc, tier in new_rows)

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
