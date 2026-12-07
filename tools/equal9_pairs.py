"""
equal9_pairs.py -- library for tools/gen_allpairs.py --family equal9: 9x9 two-star boards whose regions all have 9 cells (the `9x9_equal_area` family).

Like mondrian_pairs.py, but the two-star placement universe on 9x9 is far too large for a dense bit-vector per board. These boards have few
solutions (median ~25), so each board's solutions are kept as ids in an inverted index and every pair's shared-solution count comes from counting
index hits. A pair (A, g(B)) is a puzzle iff exactly one solution is common.
"""
import os
import sys
from collections import Counter

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from board_utils import ALPHABET  # noqa: E402

N = 9
PAIRS = [(a, b) for a in range(N) for b in range(a + 2, N)]


def _tf(g, r, c):
    for _ in range(g & 3):
        r, c = c, N - 1 - r
    if g & 4:
        c = N - 1 - c
    return r, c


CELL_MAP = [[(lambda r, c: (lambda rc: rc[0] * N + rc[1])(_tf(g, r, c)))(i // N, i % N) for i in range(N * N)] for g in range(8)]


def transform_board(b, g):
    cells = [None] * (N * N)
    for i, ch in enumerate(b):
        cells[CELL_MAP[g][i]] = ch
    return "".join(cells)


def relabel(b):
    m = {}
    return "".join(m.setdefault(ch, ALPHABET[len(m)]) for ch in b)


def canon(b):
    return min(relabel(transform_board(b, g)) for g in range(8))


def grid_of(b):
    return [ALPHABET.index(ch) for ch in b]


def solutions2(grid):
    """all placements with 2 stars per row, column and region and no two stars touching; each as a sorted tuple of 18 cell indices"""
    out, cur = [], []

    def rec(r, colcnt, regcnt, prev):
        if r == N:
            if all(c == 2 for c in colcnt):
                out.append(tuple(sorted(cur)))
            return
        for a, b in PAIRS:
            if colcnt[a] >= 2 or colcnt[b] >= 2:
                continue
            if prev is not None and (abs(a - prev[0]) <= 1 or abs(a - prev[1]) <= 1 or abs(b - prev[0]) <= 1 or abs(b - prev[1]) <= 1):
                continue
            ra, rb = grid[r * N + a], grid[r * N + b]
            if regcnt[ra] >= 2 or regcnt[rb] >= 2 or (ra == rb and regcnt[ra] > 0):
                continue
            colcnt[a] += 1; colcnt[b] += 1; regcnt[ra] += 1; regcnt[rb] += 1
            cur.extend((r * N + a, r * N + b))
            rem = N - 1 - r
            if all(2 - colcnt[c] <= rem for c in range(N)):
                rec(r + 1, colcnt, regcnt, (a, b))
            cur.pop(); cur.pop()
            colcnt[a] -= 1; colcnt[b] -= 1; regcnt[ra] -= 1; regcnt[rb] -= 1

    rec(0, [0] * N, [0] * N, None)
    return out


def sol_string(sol):
    s = set(sol)
    return "".join("x" if i in s else "." for i in range(N * N))


def _inverse(g):
    for h in range(8):
        if all(CELL_MAP[h][CELL_MAP[g][c]] == c for c in range(N * N)):
            return h


INV = [_inverse(g) for g in range(8)]


def transform_sol(sol, g):
    return tuple(sorted(CELL_MAP[g][c] for c in sol))


# ------------------------------------------------------------- matching
def match_all(sols_by_board):
    """sols_by_board: list (one per board) of lists of solutions (tuples). Returns the set of (i, j), i < j, such that some relative orientation of
    board j shares exactly one solution with board i."""
    ids = {}
    base = []
    for sols in sols_by_board:
        base.append(np.fromiter((ids.setdefault(s, len(ids)) for s in sols), dtype=np.int64, count=len(sols)))
    # inverted index (orientation 0): solution id -> boards containing it
    owners = np.concatenate([np.full(len(a), i, dtype=np.int32) for i, a in enumerate(base)])
    allids = np.concatenate(base)
    order = np.argsort(allids, kind="stable")
    sid, own = allids[order], owners[order]
    starts = np.searchsorted(sid, np.arange(len(ids) + 1))
    found = set()
    for i, sols in enumerate(sols_by_board):
        for g in range(8):
            hits = []
            for s in sols:
                t = ids.get(transform_sol(s, g))     # g(s) is a solution of board j  <=>  s' = g(s) in S_j
                if t is not None:
                    hits.append(own[starts[t]:starts[t + 1]])
            if not hits:
                continue
            cnt = Counter(np.concatenate(hits).tolist())
            for j, c in cnt.items():
                if c == 1 and j != i:
                    found.add((min(i, j), max(i, j)))
    return found


def sample_pairs(sols_by_board, seed=0, per_board=3):
    """Lazy version of match_all for huge pair spaces (on this family ~64% of all board pairs are puzzles, so 140k boards give billions):
    visit the boards in random order and for each yield up to `per_board` random partners (j, any relative orientation) that share exactly one
    solution with it. Yields (i, j) with i != j; the same unordered pair can recur, so dedupe at the caller."""
    import random
    rng = random.Random(seed)
    ids = {}
    base = []
    for sols in sols_by_board:
        base.append(np.fromiter((ids.setdefault(s, len(ids)) for s in sols), dtype=np.int64, count=len(sols)))
    owners = np.concatenate([np.full(len(a), i, dtype=np.int32) for i, a in enumerate(base)])
    allids = np.concatenate(base)
    order = np.argsort(allids, kind="stable")
    sid, own = allids[order], owners[order]
    starts = np.searchsorted(sid, np.arange(len(ids) + 1))
    visit = list(range(len(sols_by_board)))
    rng.shuffle(visit)
    for i in visit:
        sols = sols_by_board[i]
        partners = {}
        for g in range(8):
            hits = []
            for s in sols:
                t = ids.get(transform_sol(s, g))
                if t is not None:
                    hits.append(own[starts[t]:starts[t + 1]])
            if hits:
                allh = np.concatenate(hits)
                u, c = np.unique(allh, return_counts=True)
                for j in u[c == 1]:
                    if j != i:
                        partners.setdefault(int(j), INV[g])
        if partners:
            for j in rng.sample(sorted(partners), min(per_board, len(partners))):
                yield i, j, partners[j]


# ------------------------------------------------------------- turning matches into puzzles
def make_puzzle(bi, bj, gp=None):
    """(board_1, board_2, solution string) for a pair whose only shared solution is unique, else None. With `gp` (the orientation found by
    sample_pairs) only that one is checked, which needs 2 solves instead of up to 16."""
    si = set(solutions2(grid_of(bi)))
    if gp is not None:
        bj2 = transform_board(bj, gp)
        common = si & {transform_sol(t, gp) for t in solutions2(grid_of(bj))}
        return (bi, bj2, sol_string(next(iter(common)))) if len(common) == 1 else None
    for g in range(8):
        bj2 = transform_board(bj, g)
        common = si & set(solutions2(grid_of(bj2)))
        if len(common) == 1:
            return bi, bj2, sol_string(next(iter(common)))
    return None


_SC = None


def score_job(args):
    global _SC
    from scorer import StarBattlePuzzle
    import mondrian_pairs
    if _SC is None:
        _SC = mondrian_pairs.make_scorer()
    bi, bj = args[0], args[1]
    pz = make_puzzle(bi, bj, args[2] if len(args) > 2 else None)
    if pz is None:
        return None
    b1, b2, sol = pz
    p = StarBattlePuzzle(n=N, boards=[b1, b2], solution_str=sol, name="x", stars_per_unit=2)
    solved, score, tier = _SC.solve(p)
    return b1, b2, sol, score, tier
