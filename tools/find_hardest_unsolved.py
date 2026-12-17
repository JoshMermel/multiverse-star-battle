#!/usr/bin/env python3
"""
find_hardest_unsolved.py

For every UNSOLVED-tier puzzle in an input book/pool CSV, re-run the
logic-rule solver and measure how many cells it actually managed to fill
in before getting stuck -- a direct measure of how resistant a puzzle is
to the rule-based solver, and a better "hardest" ranking for hand-picking
UNSOLVED bonus puzzles than raw score. Score is a sum of *rule weights*,
not a cell count: a puzzle can rack up a high score from a few
rare/heavy-weight rules while still resolving nearly the whole board, or
end up with a low score from lots of cheap rules that still fill most of
it. Cells-remaining-when-stuck measures the thing we actually care about
directly.

Filters to tier == 'UNSOLVED' rows from the CSV BEFORE re-solving, as a
pure performance optimization: an UNSOLVED tier already means the
original scoring run found the puzzle resists the full rule ladder, and
solved/other-tier puzzles have every cell filled by definition (they'd
trivially report 0 cells remaining), so there's nothing to learn by
re-solving them here.

Usage:
    python3 find_hardest_unsolved.py <input_csv> [--top N] [--output out.csv]

<input_csv> must have the usual name,N,board_1[,board_2,...],solution,
score,tier,is_solved schema (see board_utils.board_columns for the
board_N column convention).
"""
import argparse
import csv
import os
import signal
import sys
from concurrent.futures import ProcessPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scorer import StarBattlePuzzle, CompositeScorer  # noqa: E402
from board_utils import board_columns  # noqa: E402

# Cap on how long a single puzzle's re-solve may run for. UNSOLVED puzzles
# are exactly the ones whose large/ambiguous regions make the multi-star
# lookahead rules' combinatorial enumeration work hardest (that's WHY
# they're stuck), so a handful of pathological ones could otherwise stall
# an unattended overnight batch indefinitely. On timeout we read
# puzzle.grid as it stands at that moment (always a valid partial state --
# every rule commits one cell at a time via validate_and_set, never a
# torn/partial write) and flag the row as timed_out rather than blocking.
# A puzzle that trips this is arguably AS hard as it gets (it kept the
# solver busy retrying expensive rules round after round without cracking
# it), so timed-out rows still rank near the top by cells_remaining, just
# possibly a slight underestimate from being cut off mid-round.
PER_PUZZLE_TIMEOUT_S = 180


class _PuzzleTimeout(Exception):
    pass


def _alarm_handler(signum, frame):
    raise _PuzzleTimeout()


def _infer_stars_per_unit(n, solution):
    """Mirrors gen_puzzles.py's helper of the same name -- the most stars
    found in any one row of the solution, so we never have to separately
    track or guess stars_per_unit for an input file."""
    return max(
        (solution[r * n:(r + 1) * n].count('x') for r in range(n)),
        default=1,
    ) or 1


def _measure_one(task):
    """Worker function: re-solves one puzzle and reports how many
    non-void cells the rule engine managed to fill in before getting
    stuck. Rebuilds its own StarBattlePuzzle/CompositeScorer from plain,
    picklable inputs (same convention as scorer/parallel.py's
    _score_one) rather than passing those objects across the process
    boundary. Keyed by row index (not name) since names aren't
    guaranteed unique within a batch."""
    row_idx, n, boards, solution, name, stars_per_unit = task
    puzzle = StarBattlePuzzle(n, boards, solution, name, stars_per_unit=stars_per_unit)
    scorer = CompositeScorer()

    timed_out = False
    old_handler = signal.signal(signal.SIGALRM, _alarm_handler)
    signal.alarm(PER_PUZZLE_TIMEOUT_S)
    try:
        scorer.solve(puzzle)  # mutates puzzle.grid in place; return values unused here
    except _PuzzleTimeout:
        timed_out = True
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, old_handler)

    total_non_void = n * n - len(puzzle.void_cells)
    symbols_placed = sum(
        1 for idx, val in enumerate(puzzle.grid)
        if idx not in puzzle.void_cells and val is not None
    )
    cells_remaining = total_non_void - symbols_placed
    return row_idx, symbols_placed, total_non_void, cells_remaining, timed_out


def analyze(input_csv, max_workers=None, progress_every=100):
    with open(input_csv, newline='') as f:
        reader = csv.DictReader(f)
        fieldnames = reader.fieldnames or []
        board_cols = board_columns(fieldnames)
        if not board_cols:
            raise SystemExit(f"Error: no board_N columns found in {input_csv}")
        rows = [r for r in reader if r.get('tier') == 'UNSOLVED']

    print(f"{len(rows)} UNSOLVED-tier rows found in {input_csv}; "
          f"re-solving each to measure stuck progress...", flush=True)

    tasks = []
    for row_idx, row in enumerate(rows):
        n = int(row['N'])
        boards = [row[c] for c in board_cols]
        stars_per_unit = _infer_stars_per_unit(n, row['solution'])
        tasks.append((row_idx, n, boards, row['solution'], row['name'], stars_per_unit))

    # UNSOLVED puzzles are exactly the ones that make the multi-star
    # lookahead rules' combinatorial enumeration work hardest (that's WHY
    # they're stuck -- the rule ladder couldn't cheaply resolve them), so
    # this can be considerably slower per-puzzle than ordinary scoring.
    # Embarrassingly parallel across puzzles, same as
    # scorer.parallel.score_puzzles_parallel, so spread it across every
    # core rather than solving thousands of these sequentially.
    # chunksize=1 rather than a larger batch: individual puzzle solve times
    # vary hugely here (that's the whole point of this script), so handing
    # out one task at a time keeps all cores fed instead of stranding
    # several idle while one worker's chunk happens to contain the slow
    # outliers.
    completed = 0
    timeout_count = 0
    metrics_by_idx = {}
    with ProcessPoolExecutor(max_workers=max_workers or os.cpu_count()) as pool:
        for row_idx, symbols_placed, total_non_void, cells_remaining, timed_out in pool.map(
                _measure_one, tasks, chunksize=1):
            metrics_by_idx[row_idx] = (symbols_placed, total_non_void, cells_remaining, timed_out)
            completed += 1
            if timed_out:
                timeout_count += 1
                print(f"  ...{rows[row_idx]['name']} hit the {PER_PUZZLE_TIMEOUT_S}s "
                      f"timeout (partial result kept)", flush=True)
            if progress_every and completed % progress_every == 0:
                print(f"  ...{completed}/{len(rows)} re-solved "
                      f"({timeout_count} timed out so far)", flush=True)

    results = []
    for row_idx, row in enumerate(rows):
        symbols_placed, total_non_void, cells_remaining, timed_out = metrics_by_idx[row_idx]
        results.append({
            **row,
            'symbols_placed': symbols_placed,
            'total_non_void_cells': total_non_void,
            'cells_remaining': cells_remaining,
            'timed_out': timed_out,
        })

    # Hardest first: most cells still empty when the solver got stuck.
    results.sort(key=lambda r: r['cells_remaining'], reverse=True)
    return results, fieldnames


def main():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('input_csv')
    parser.add_argument('--top', type=int, default=20,
                         help='How many hardest puzzles to print (default 20)')
    parser.add_argument('--output',
                         help='Optional: write ALL re-solved UNSOLVED rows '
                              '(sorted hardest-first, with the new columns) to this CSV')
    parser.add_argument('--workers', type=int, default=None,
                         help='Process-pool size (default: os.cpu_count())')
    args = parser.parse_args()

    results, orig_fieldnames = analyze(args.input_csv, max_workers=args.workers)

    if not results:
        print("No UNSOLVED-tier rows found -- nothing to rank.")
        return

    n_show = min(args.top, len(results))
    print(f"\nTop {n_show} hardest UNSOLVED puzzles "
          f"(most cells left empty when the solver got stuck):\n")
    print(f"{'name':<24} {'N':>4} {'placed':>8} {'remaining':>10} {'total':>7} {'orig_score':>10}")
    for r in results[:n_show]:
        print(f"{r['name']:<24} {r['N']:>4} {r['symbols_placed']:>8} "
              f"{r['cells_remaining']:>10} {r['total_non_void_cells']:>7} {r['score']:>10}")

    if args.output:
        out_fields = orig_fieldnames + ['symbols_placed', 'total_non_void_cells', 'cells_remaining', 'timed_out']
        with open(args.output, 'w', newline='') as f:
            writer = csv.DictWriter(f, fieldnames=out_fields)
            writer.writeheader()
            writer.writerows(results)
        print(f"\nWrote {len(results)} rows to {args.output}")


if __name__ == '__main__':
    main()
