#!/usr/bin/env python3
"""
book_gen.py

Filters a puzzle CSV (columns: name,N,board_1[,board_2,...],solution,score,tier,is_solved)
down to a fixed-size selection at a given difficulty tier and score range, choosing
rows so that the resulting score distribution is as close to uniform as possible
across [min_score, max_score].

The number of board_N columns is detected automatically from the header, so the
script works with 1-board, 2-board, 3-board (or more) CSVs without any changes.

Selection approach
-------------------
1. Keep only rows with tier == target_tier and min_score <= score <= max_score.
2. If fewer than `count` such rows exist, error out.
3. Split [min_score, max_score] into `count` equal-width bins. For each bin (in a
   randomized order, to avoid systematic bias), greedily claim the not-yet-used
   candidate row whose score is closest to that bin's center.
4. Some bins may have no nearby candidate left if scores are clumped, while
   other regions have surplus candidates. Any remaining unfilled slots are
   backfilled by repeatedly taking the unused candidate closest to the
   center of whichever empty bin is least-well-covered, so the output always
   has exactly `count` rows whenever `count` candidates exist in total.
5. Output rows are written sorted by score.

Usage
-----
    python3 book_gen.py <input.csv> <output.csv> <tier> <min_score> <max_score> <count>

Example
-------
    python3 book_gen.py puzzles.csv book1.csv Medium 20 60 25
"""

import csv
import re
import sys


class BookGenError(Exception):
    pass


def read_rows(input_path):
    with open(input_path, newline="") as infile:
        reader = csv.reader(infile)
        rows = list(reader)

    has_header = rows and rows[0][:2] == ["name", "N"]
    if not has_header:
        raise BookGenError(
            "Input CSV must have a header row starting with 'name,N'."
        )

    header = rows[0]
    data_rows = rows[1:]

    try:
        score_col = header.index("score")
        tier_col = header.index("tier")
    except ValueError as e:
        raise BookGenError(f"Header is missing a required column: {e}") from e

    return header, data_rows, score_col, tier_col


def filter_candidates(data_rows, score_col, tier_col, target_tier, min_score, max_score):
    candidates = []
    for row in data_rows:
        if not row:
            continue
        score = float(row[score_col])
        tier = row[tier_col]
        if tier == target_tier and min_score <= score <= max_score:
            candidates.append(row)
    return candidates


def select_uniform(candidates, score_col, min_score, max_score, count):
    """
    Greedily selects `count` rows from `candidates` so that scores are spread
    as evenly as possible across [min_score, max_score]. Assumes
    len(candidates) >= count (caller is responsible for checking this).
    """
    remaining = list(candidates)
    remaining.sort(key=lambda row: float(row[score_col]))

    if count == 1:
        bin_centers = [(min_score + max_score) / 2.0]
    else:
        width = (max_score - min_score) / count
        bin_centers = [min_score + width * (i + 0.5) for i in range(count)]

    selected = []
    used = [False] * len(remaining)

    def claim_closest(center):
        best_i = None
        best_dist = None
        for i, row in enumerate(remaining):
            if used[i]:
                continue
            dist = abs(float(row[score_col]) - center)
            if best_dist is None or dist < best_dist:
                best_dist = dist
                best_i = i
        used[best_i] = True
        return remaining[best_i]

    # Pass 1: one closest-match claim per bin center.
    for center in bin_centers:
        if all(used):
            break
        selected.append(claim_closest(center))

    # Pass 2: backfill any shortfall (some bins may have been "won" by a
    # candidate another bin also wanted, or candidates ran out locally).
    # Repeat using the same bin centers, skipping centers we can't help
    # because everything is used, until we hit `count`.
    centers_cycle = bin_centers
    idx = 0
    while len(selected) < count and not all(used):
        center = centers_cycle[idx % len(centers_cycle)]
        selected.append(claim_closest(center))
        idx += 1

    selected.sort(key=lambda row: float(row[score_col]))
    return selected


def process(input_path, output_path, target_tier, min_score, max_score, count):
    header, data_rows, score_col, tier_col = read_rows(input_path)
    considered = len(data_rows)

    candidates = filter_candidates(
        data_rows, score_col, tier_col, target_tier, min_score, max_score
    )

    if len(candidates) < count:
        raise BookGenError(
            f"Requested {count} puzzles for tier='{target_tier}' in score range "
            f"[{min_score}, {max_score}], but only {len(candidates)} matching "
            f"puzzle(s) found out of {considered} considered."
        )

    selected = select_uniform(candidates, score_col, min_score, max_score, count)

    with open(output_path, "w", newline="") as outfile:
        writer = csv.writer(outfile)
        writer.writerow(header)
        writer.writerows(selected)

    scores = [float(row[score_col]) for row in selected]
    print("=== Summary ===")
    print(f"Rows considered:        {considered}")
    print(f"Candidates in range:    {len(candidates)} (tier='{target_tier}', "
          f"score in [{min_score}, {max_score}])")
    print(f"Rows selected:          {len(selected)}")
    print(f"Selected score range:   [{min(scores):.2f}, {max(scores):.2f}]")
    print(f"Selected scores:        {[round(s, 2) for s in scores]}")


def main():
    if len(sys.argv) != 7:
        print(
            "Usage: python3 book_gen.py <input.csv> <output.csv> <tier> "
            "<min_score> <max_score> <count>"
        )
        sys.exit(1)

    input_path = sys.argv[1]
    output_path = sys.argv[2]
    target_tier = sys.argv[3]
    min_score = float(sys.argv[4])
    max_score = float(sys.argv[5])
    count = int(sys.argv[6])

    if min_score > max_score:
        print(f"Error: min_score ({min_score}) is greater than max_score ({max_score}).")
        sys.exit(1)
    if count <= 0:
        print(f"Error: count must be positive, got {count}.")
        sys.exit(1)

    try:
        process(input_path, output_path, target_tier, min_score, max_score, count)
    except BookGenError as e:
        print(f"Error: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
