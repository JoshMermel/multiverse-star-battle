#!/usr/bin/env python3
"""
gen_equal9_easy.py -- generate Beginner, Medium, and Hard 9x9_equal_area (2-star) puzzles
without 1x9 straight-strip regions.

Two stages (both parallelized across --workers cores):
  Stage 1 (Natural Hard pairing):
      Samples strip-free boards from the existing 9x9_equal_area pool, scores each solo with
      Beginner+Medium rules to pick high-deduction boards (solo_bm >= 4, 2 <= #sols <= 80),
      pairs them using equal9_pairs.sample_pairs (precomputed solutions, no redundant solver
      calls), and scores pairs capped at Hard. Yields pure natural Hard (and occasional
      Medium/Beginner) puzzles.
  Stage 2 (Solution-preserving ReCom hill-climbing):
      Starting from disjoint Hard (and easy Expert) seeds, applies solution-preserving
      spanning-tree ReCom moves (banning 1x9 straight regions) to maximize decided cells
      under Beginner-only rules (for Beginner target) or Beginner+Medium rules (for Medium
      target). Emits at most ONE puzzle per seed for high visual variety.

Every emitted puzzle is strictly verified:
  - 9 contiguous regions of exact size 9 on both boards, zero 1x9 straight strips
  - Swastika-free on both boards
  - Unique 2-star solution via equal9_pairs.solutions2
  - Full CompositeScorer(..., raise_on_error=True) verification
  - Deduplicated mod D4 + board-swap against the existing pool and earlier outputs

Usage:
    tools/venv/bin/python tools/gen_equal9_easy.py --workers 8
    tools/venv/bin/python tools/gen_equal9_easy.py --smoke --workers 4
"""
import argparse
import csv
import multiprocessing as mp
import os
import random
import sys
import time
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from equal9_pairs import (  # noqa: E402
    CELL_MAP,
    INV,
    grid_of,
    relabel,
    sample_pairs,
    sol_string,
    solutions2,
    transform_board,
    transform_sol,
)
from filter import board_contains_swastika  # noqa: E402
from puzzle_deduper import PuzzleDeduper  # noqa: E402
from scorer import CompositeScorer, StarBattlePuzzle  # noqa: E402
from voting_district_generator import VotingDistrictGenerator  # noqa: E402

N = 9
POOL_DEFAULT = os.path.join(HERE, "library", "playground", "equal_area_2_star_scored.csv")
OUT_DEFAULT = os.path.join(HERE, "library", "playground", "equal_area_2_star_easy.csv")
HEADER = ["name", "N", "board_1", "board_2", "solution", "score", "tier", "is_solved"]

GRID_ADJ = [[] for _ in range(N * N)]
for _r in range(N):
    for _c in range(N):
        _i = _r * N + _c
        for _dr, _dc in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            _nr, _nc = _r + _dr, _c + _dc
            if 0 <= _nr < N and 0 <= _nc < N:
                GRID_ADJ[_i].append(_nr * N + _nc)


def has_1x9_board(board_str):
    regs = {}
    for i, ch in enumerate(board_str):
        regs.setdefault(ch, []).append(i)
    for cells in regs.values():
        if len({i // N for i in cells}) == 1 or len({i % N for i in cells}) == 1:
            return True
    return False


def is_strip_cells(cells):
    return len({i // N for i in cells}) == 1 or len({i % N for i in cells}) == 1


def verify_equal_contiguous_no_strip(board_str):
    if len(board_str) != N * N:
        return False
    regs = {}
    for i, ch in enumerate(board_str):
        regs.setdefault(ch, set()).add(i)
    if len(regs) != N:
        return False
    for cells in regs.values():
        if len(cells) != N:
            return False
        if is_strip_cells(cells):
            return False
        # BFS contiguity
        start = next(iter(cells))
        seen = {start}
        stack = [start]
        while stack:
            u = stack.pop()
            for nb in GRID_ADJ[u]:
                if nb in cells and nb not in seen:
                    seen.add(nb)
                    stack.append(nb)
        if len(seen) != N:
            return False
    return True


def grid_to_str(g):
    return relabel("".join(chr(ord("A") + x) for x in g))


# ── Worker globals ───────────────────────────────────────────────────────────

_SC_BEG = None
_SC_MED = None
_SC_HARD = None
_SC_FULL = None
_VDG = None


def _init_worker():
    global _SC_BEG, _SC_MED, _SC_HARD, _SC_FULL, _VDG
    _SC_BEG = CompositeScorer()
    _SC_BEG.rules_2_star = [r for r in _SC_BEG.rules_2_star if r[2] == "Beginner"]

    _SC_MED = CompositeScorer()
    _SC_MED.rules_2_star = [r for r in _SC_MED.rules_2_star if r[2] in ("Beginner", "Medium")]

    _SC_HARD = CompositeScorer()
    _SC_HARD.rules_2_star = [r for r in _SC_HARD.rules_2_star if r[2] in ("Beginner", "Medium", "Hard")]

    _SC_FULL = CompositeScorer()
    _VDG = VotingDistrictGenerator(N)


# ── Stage 1 workers: solo screening & Hard-capped pair scoring ───────────────

def _screen_board_worker(args):
    """Score a single board solo (Beg+Med rules) and compute its 2-star solutions if promising."""
    b, min_solo, min_sols, max_sols = args
    if has_1x9_board(b) or board_contains_swastika(b, N):
        return None
    sols = solutions2(grid_of(b))
    if not (min_sols <= len(sols) <= max_sols):
        return None
    p = StarBattlePuzzle(N, [b], sol_string(sols[0]), "s", stars_per_unit=2)
    solved, sc, _ = _SC_MED.solve(p)
    solo_bm = N * N if solved else sc
    if solo_bm < min_solo:
        return None
    return (b, solo_bm, sols)


def _score_pair_worker(args):
    """Score a pre-matched (b1, b2, sol_str) pair capped at Hard, then fully verify hits."""
    b1, b2, sol_str = args
    p_cap = StarBattlePuzzle(N, [b1, b2], sol_str, "p", stars_per_unit=2)
    solved_cap, _, _ = _SC_HARD.solve(p_cap)
    if not solved_cap:
        return None
    # Full verification
    p_full = StarBattlePuzzle(N, [b1, b2], sol_str, "p", stars_per_unit=2)
    ok, score, tier = _SC_FULL.solve(p_full, raise_on_error=True)
    if not ok or tier not in ("Beginner", "Medium", "Hard"):
        return None
    return (b1, b2, sol_str, score, tier)


# ── Stage 2 workers: solution-preserving ReCom hill-climbing ─────────────────

def _build_adj_and_regions(grid):
    regs = [set() for _ in range(N)]
    for i, r in enumerate(grid):
        regs[r].add(i)
    adj_pairs = set()
    for i in range(N * N):
        a = grid[i]
        for j in GRID_ADJ[i]:
            b = grid[j]
            if a < b:
                adj_pairs.add((a, b))
    return regs, list(adj_pairs)


def _subtree_cells(tree_adj, child, parent):
    part = {child}
    stack = [child]
    while stack:
        u = stack.pop()
        for nb in tree_adj[u]:
            if nb != parent and nb not in part:
                part.add(nb)
                stack.append(nb)
    return part


def _recom_move(grid, sol_set, rng):
    regs, adj_pairs = _build_adj_and_regions(grid)
    rng.shuffle(adj_pairs)
    for r1, r2 in adj_pairs[:8]:
        blob = regs[r1] | regs[r2]
        blob_list = list(blob)
        blob_adj = {u: [nb for nb in GRID_ADJ[u] if nb in blob] for u in blob}
        for _ in range(3):
            tree = _VDG._random_spanning_tree(blob_list, blob_adj)
            cuts = _VDG._find_balance_edges(tree, blob)
            if not cuts:
                continue
            rng.shuffle(cuts)
            for child, parent in cuts:
                part_a = _subtree_cells(tree, child, parent)
                if sum(1 for u in part_a if u in sol_set) != 2:
                    continue
                if part_a == regs[r1] or part_a == regs[r2]:
                    continue
                part_b = blob - part_a
                if is_strip_cells(part_a) or is_strip_cells(part_b):
                    continue
                ng = list(grid)
                for u in part_a:
                    ng[u] = r1
                for u in part_b:
                    ng[u] = r2
                return ng
    return None


def _eval_beg_med(b1, b2, sol_str, target):
    if target == "Beginner":
        p1 = StarBattlePuzzle(N, [b1, b2], sol_str, "c", stars_per_unit=2)
        sb, scb, _ = _SC_BEG.solve(p1)
        if sb:
            return (81, 81)
        p2 = StarBattlePuzzle(N, [b1, b2], sol_str, "c", stars_per_unit=2)
        sm, scm, _ = _SC_MED.solve(p2)
        return (scb, 81 if sm else scm)
    else:
        # Medium-only: skip redundant Beginner pass on every step (~2x faster!)
        p2 = StarBattlePuzzle(N, [b1, b2], sol_str, "c", stars_per_unit=2)
        sm, scm, _ = _SC_MED.solve(p2)
        return (81 if sm else scm, 0)


def _verify_climbed(g1, g2, b1, b2, sol_str):
    if board_contains_swastika(b1, N) or board_contains_swastika(b2, N):
        return None
    if not verify_equal_contiguous_no_strip(b1) or not verify_equal_contiguous_no_strip(b2):
        return None
    s1 = set(solutions2(g1))
    if not s1:
        return None
    s2 = set(solutions2(g2))
    common = s1 & s2
    if len(common) != 1:
        return None
    verified_sol = sol_string(next(iter(common)))
    if verified_sol != sol_str:
        return None
    p = StarBattlePuzzle(N, [b1, b2], sol_str, "v", stars_per_unit=2)
    ok, score, tier = _SC_FULL.solve(p, raise_on_error=True)
    if not ok:
        return None
    return (b1, b2, sol_str, score, tier)


def _climb_worker(args):
    """Climb a single seed toward target ('Beginner' or 'Medium'). Emits at most 1 puzzle.
    Returns (seed_idx, result_tuple_or_None)."""
    seed_idx, b1_init, b2_init, sol_str, target, seed_int, max_steps, max_stagnant = args
    rng = random.Random(seed_int)
    # Also seed stdlib random used inside VotingDistrictGenerator._random_spanning_tree
    random.seed(seed_int ^ 0x5A5A5A5A)

    g1 = grid_of(b1_init)
    g2 = grid_of(b2_init)
    sol_set = {i for i, ch in enumerate(sol_str) if ch == "x"}
    b1, b2 = grid_to_str(g1), grid_to_str(g2)
    cur_key = _eval_beg_med(b1, b2, sol_str, target)
    stagnant = 0
    fallback_med = None  # For Beginner climbs: remember first verified Medium in case Beginner never hits

    for _ in range(max_steps):
        which = rng.randint(0, 1)
        cand = _recom_move(g1 if which == 0 else g2, sol_set, rng)
        if cand is None:
            stagnant += 1
            if stagnant > max_stagnant:
                break
            continue
        ng1, ng2 = (cand, g2) if which == 0 else (g1, cand)
        nb1, nb2 = grid_to_str(ng1), grid_to_str(ng2)
        nkey = _eval_beg_med(nb1, nb2, sol_str, target)
        if nkey > cur_key or (nkey == cur_key and rng.random() < 0.35):
            if nkey > cur_key:
                stagnant = 0
            else:
                stagnant += 1
            g1, g2, b1, b2, cur_key = ng1, ng2, nb1, nb2, nkey
            if target == "Beginner":
                if cur_key[0] == 81:
                    res = _verify_climbed(g1, g2, b1, b2, sol_str)
                    if res is not None and res[4] == "Beginner":
                        return (seed_idx, res)
                elif cur_key[1] == 81 and fallback_med is None:
                    res = _verify_climbed(g1, g2, b1, b2, sol_str)
                    if res is not None and res[4] == "Medium":
                        fallback_med = res
            else:
                if cur_key[0] == 81:
                    res = _verify_climbed(g1, g2, b1, b2, sol_str)
                    if res is not None and res[4] in ("Medium", "Beginner"):
                        return (seed_idx, res)
                    return (seed_idx, None)
        else:
            stagnant += 1
            if stagnant > max_stagnant:
                break
    return (seed_idx, fallback_med)


# ── Main orchestration ───────────────────────────────────────────────────────

def load_existing_pool(pool_path):
    ded = PuzzleDeduper()
    boards = set()
    existing_hards = []
    existing_experts = []
    existing_gms = []
    existing_unsolved_hi = []
    counts = Counter()
    with open(pool_path, newline="") as f:
        for r in csv.DictReader(f):
            b1, b2 = r["board_1"], r["board_2"]
            ded.register([b1, b2], N)
            boards.add(b1)
            boards.add(b2)
            t = r["tier"]
            counts[t] += 1
            if has_1x9_board(b1) or has_1x9_board(b2):
                continue
            sc = int(r["score"]) if r["score"].isdigit() else 0
            if t == "Hard":
                existing_hards.append((b1, b2, r["solution"], sc))
            elif t == "Expert":
                existing_experts.append((b1, b2, r["solution"], sc))
            elif t == "Grandmaster":
                existing_gms.append((b1, b2, r["solution"], sc))
            elif t == "UNSOLVED" and sc >= 12:
                existing_unsolved_hi.append((b1, b2, r["solution"], sc))
    existing_experts.sort(key=lambda x: x[3])  # easiest Experts first
    existing_unsolved_hi.sort(key=lambda x: -x[3])  # highest decided-cell UNSOLVED first
    return ded, sorted(boards), existing_hards, existing_experts, existing_gms, existing_unsolved_hi, counts


def save_rows(out_path, records):
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=HEADER, lineterminator="\n")
        w.writeheader()
        for idx, (b1, b2, sol_str, score, tier, tag) in enumerate(records, 1):
            w.writerow({
                "name": f"puzzle_{tag}_{idx}",
                "N": N,
                "board_1": b1,
                "board_2": b2,
                "solution": sol_str,
                "score": score,
                "tier": tier,
                "is_solved": "True",
            })


def main():
    ap = argparse.ArgumentParser(description="Generate easy 9x9_equal_area puzzles (no 1x9 strips).")
    ap.add_argument("--pool", default=POOL_DEFAULT)
    ap.add_argument("--out", default=OUT_DEFAULT)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--seed", type=int, default=20261207)
    ap.add_argument("--board-sample", type=int, default=55000, help="Boards to screen for Stage 1")
    ap.add_argument("--min-solo", type=int, default=4, help="Min solo Beg+Med decided cells for Stage 1")
    ap.add_argument("--per-board", type=int, default=100, help="Pairs sampled per screened board in Stage 1")
    ap.add_argument("--target-hard", type=int, default=1150, help="Total new Stage 1 Hards (includes climb seeds)")
    ap.add_argument("--keep-hard", type=int, default=550, help="New Stage 1 Hards reserved untouched for the pool")
    ap.add_argument("--target-beg", type=int, default=150, help="Target new Beginner puzzles")
    ap.add_argument("--target-med", type=int, default=500, help="Target new Medium puzzles")
    ap.add_argument("--extra-hard-seeds", type=int, default=0, help="In --resume mode, harvest this many fresh Stage 1 Hard climb seeds")
    ap.add_argument("--resume", action="store_true", help="Load existing --out rows and resume remaining tiers")
    ap.add_argument("--smoke", action="store_true", help="Fast ~20s smoke test")
    args = ap.parse_args()

    if args.smoke:
        args.board_sample = 2500
        args.per_board = 6
        args.target_hard = 15
        args.keep_hard = 8
        args.target_beg = 4
        args.target_med = 6
        args.out = os.path.join(HERE, "library", "playground", "equal_area_2_star_easy_smoke.csv")

    t_start = time.time()
    rng = random.Random(args.seed)

    print(f"[init] Loading pool {args.pool} ...", flush=True)
    ded, all_boards, existing_hards, existing_experts, existing_gms, existing_unsolved_hi, pool_counts = load_existing_pool(args.pool)
    print(f"[init] Pool tiers: {dict(pool_counts)} | distinct boards: {len(all_boards):,}", flush=True)

    emitted = []  # (b1, b2, sol, score, tier, tag)
    emitted_by_tier = Counter()

    def try_register(b1, b2, sol_str, score, tier, tag):
        if ded.is_duplicate([b1, b2], N):
            return False
        ded.register([b1, b2], N)
        emitted.append((b1, b2, sol_str, score, tier, tag))
        emitted_by_tier[tier] += 1
        return True

    if args.resume and os.path.exists(args.out):
        with open(args.out, newline="") as f:
            for r in csv.DictReader(f):
                parts = r["name"].split("_")
                tag = parts[1] if len(parts) >= 3 else "res"
                try_register(r["board_1"], r["board_2"], r["solution"], int(r["score"]), r["tier"], tag)
        print(f"[resume] Loaded {len(emitted):,} rows from {args.out}: {dict(emitted_by_tier)}", flush=True)

    stage1_hards = []
    with mp.Pool(processes=args.workers, initializer=_init_worker) as pool:
        # ── Stage 1: High-solo natural pairing ───────────────────────────────
        need_keep_hard = emitted_by_tier["Hard"] < args.keep_hard
        need_stage1_hards = args.target_hard if need_keep_hard else args.extra_hard_seeds
        if need_stage1_hards > 0:
            t1 = time.time()
            sample_n = min(args.board_sample, len(all_boards))
            board_subset = rng.sample(all_boards, sample_n)
            print(f"[stage1] Screening {sample_n:,} boards (min_solo={args.min_solo}, workers={args.workers}) ...", flush=True)
            screen_jobs = [(b, args.min_solo, 2, 80) for b in board_subset]
            good_boards = []
            good_sols = []
            for res in pool.imap_unordered(_screen_board_worker, screen_jobs, chunksize=64):
                if res is not None:
                    good_boards.append(res[0])
                    good_sols.append(res[2])
            print(
                f"[stage1] Kept {len(good_boards):,} high-solo boards in {time.time() - t1:.1f}s "
                f"({100 * len(good_boards) / max(1, sample_n):.1f}%)",
                flush=True,
            )

            t1b = time.time()
            pair_inputs = []
            seen_ij = set()
            sols_sets = [set(s) for s in good_sols]
            for i, j, gp in sample_pairs(good_sols, seed=args.seed, per_board=args.per_board):
                key = (min(i, j), max(i, j))
                if key in seen_ij:
                    continue
                seen_ij.add(key)
                bi = good_boards[i]
                bj2 = transform_board(good_boards[j], gp)
                common = sols_sets[i] & {transform_sol(t, gp) for t in good_sols[j]}
                if len(common) != 1:
                    continue
                sol_str = sol_string(next(iter(common)))
                pair_inputs.append((relabel(bi), relabel(bj2), sol_str))
            print(
                f"[stage1] Built {len(pair_inputs):,} unique-solution pairs in {time.time() - t1b:.1f}s; scoring capped at Hard ...",
                flush=True,
            )

            t1c = time.time()
            scored_n = 0
            # Submit in 2000-pair batches so breaking early never leaves stale jobs in the Pool queue!
            for off in range(0, len(pair_inputs), 2000):
                batch = pair_inputs[off:off + 2000]
                for res in pool.imap_unordered(_score_pair_worker, batch, chunksize=32):
                    scored_n += 1
                    if res is None:
                        continue
                    b1, b2, sol_str, score, tier = res
                    if tier == "Hard":
                        if emitted_by_tier["Hard"] < args.keep_hard:
                            if try_register(b1, b2, sol_str, score, tier, "nat"):
                                stage1_hards.append((b1, b2, sol_str, score))
                        else:
                            if not ded.is_duplicate([b1, b2], N):
                                stage1_hards.append((b1, b2, sol_str, score))
                    else:
                        try_register(b1, b2, sol_str, score, tier, "nat")
                print(
                    f"[stage1] scored {scored_n:,}/{len(pair_inputs):,} ({time.time() - t1c:.1f}s) | "
                    f"natural hits: Beg={emitted_by_tier['Beginner']} Med={emitted_by_tier['Medium']} "
                    f"Hard_kept={emitted_by_tier['Hard']} Hard_total={len(stage1_hards)}/{need_stage1_hards}",
                    flush=True,
                )
                if len(stage1_hards) >= need_stage1_hards:
                    break

            print(
                f"[stage1] Done in {time.time() - t1c:.1f}s ({scored_n:,} pairs scored) | "
                f"Hard_kept={emitted_by_tier['Hard']}, Hard_climb_seeds={len(stage1_hards)}, "
                f"natural Beg={emitted_by_tier['Beginner']}, Med={emitted_by_tier['Medium']}",
                flush=True,
            )
            save_rows(args.out, emitted)
        else:
            print(f"[stage1] Skipped (already have Hard={emitted_by_tier['Hard']}/{args.keep_hard})", flush=True)

        # Build disjoint climb seed pool (never touches kept Hards or top 200 Experts):
        climb_seeds = []
        extra_hards = stage1_hards[args.keep_hard:] if need_keep_hard else stage1_hards
        rng.shuffle(extra_hards)
        climb_seeds.extend(extra_hards)
        safe_experts = existing_experts[200:] if len(existing_experts) > 250 else existing_experts
        rng.shuffle(safe_experts)
        climb_seeds.extend(safe_experts)
        gms = list(existing_gms)
        rng.shuffle(gms)
        climb_seeds.extend(gms)
        uns_hi = existing_unsolved_hi[:2500]
        rng.shuffle(uns_hi)
        climb_seeds.extend(uns_hi)
        print(
            f"[stage2] Disjoint climb seed pool: {len(climb_seeds):,} seeds "
            f"({len(extra_hards)} fresh Hards + {len(safe_experts)} Experts + {len(gms)} GMs + {len(uns_hi)} hi-UNSOLVED)",
            flush=True,
        )

        retired_seeds = set()

        def run_climb_stage(stage_label, target_tier, target_count, max_steps, max_stagnant, rng_offset, max_passes=4):
            t_stage = time.time()
            for p_idx in range(max_passes):
                if emitted_by_tier[target_tier] >= target_count:
                    break
                avail = [i for i in range(len(climb_seeds)) if i not in retired_seeds]
                if not avail:
                    break
                if p_idx > 0:
                    rng.shuffle(avail)
                print(
                    f"[{stage_label} pass {p_idx + 1}] Climbing up to {len(avail):,} unretired seeds "
                    f"(have {target_tier}={emitted_by_tier[target_tier]}/{target_count}) ...",
                    flush=True,
                )
                tried = 0
                # Submit in 64-seed batches so early stop never leaves stale tasks in the Pool queue!
                for off in range(0, len(avail), 64):
                    if emitted_by_tier[target_tier] >= target_count:
                        break
                    sub_idx = avail[off:off + 64]
                    jobs = [
                        (idx, climb_seeds[idx][0], climb_seeds[idx][1], climb_seeds[idx][2],
                         target_tier, args.seed + rng_offset + p_idx * 50000 + idx, max_steps, max_stagnant)
                        for idx in sub_idx
                    ]
                    for seed_idx, res in pool.imap_unordered(_climb_worker, jobs, chunksize=4):
                        tried += 1
                        if res is not None:
                            b1, b2, sol_str, score, tier = res
                            tag = "beg" if tier == "Beginner" else "med"
                            if try_register(b1, b2, sol_str, score, tier, tag):
                                retired_seeds.add(seed_idx)
                    save_rows(args.out, emitted)
                    print(
                        f"[{stage_label} p{p_idx + 1}] tried {tried}/{len(avail)} ({time.time() - t_stage:.1f}s) | "
                        f"Beg={emitted_by_tier['Beginner']}/{args.target_beg} "
                        f"Med={emitted_by_tier['Medium']}/{args.target_med} "
                        f"retired={len(retired_seeds)}",
                        flush=True,
                    )
            print(
                f"[{stage_label}] Done in {time.time() - t_stage:.1f}s | "
                f"Beg={emitted_by_tier['Beginner']}/{args.target_beg} "
                f"Med={emitted_by_tier['Medium']}/{args.target_med} "
                f"retired={len(retired_seeds)}/{len(climb_seeds)}",
                flush=True,
            )

        # ── Stage 2A: Beginner-targeted climbs (also saves fallback Medium on 0-Beg seeds) ──
        run_climb_stage("stage2a", "Beginner", args.target_beg, max_steps=140, max_stagnant=35, rng_offset=100000, max_passes=4)

        # ── Stage 2B: Medium-targeted climbs on remaining unretired seeds ───────────────────
        run_climb_stage("stage2b", "Medium", args.target_med, max_steps=140, max_stagnant=35, rng_offset=500000, max_passes=4)

    save_rows(args.out, emitted)
    elapsed = time.time() - t_start
    print(f"\n[done] Wrote {len(emitted):,} verified puzzles to {args.out} in {elapsed:.1f}s", flush=True)
    for t in ("Beginner", "Medium", "Hard"):
        sc = sorted(x[3] for x in emitted if x[4] == t)
        if sc:
            print(f"  {t:10s}: n={len(sc):4d}, min={sc[0]}, med={sc[len(sc)//2]}, max={sc[-1]}")
        else:
            print(f"  {t:10s}: n=   0")


if __name__ == "__main__":
    main()
