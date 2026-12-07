"""
mondrian_pairs.py -- library for tools/gen_allpairs.py: 8x8 one-star two-board "Mondrian" puzzles (every region a rectangle).

Boards come from the SubdivisionGenerator algorithm (split the largest rectangle, thin cuts down-weighted) with a fast pure-Python solver;
each board's solution set is a bit-vector over the 5242 non-touching 8-permutations. A pair (A, g(B)) is a puzzle iff the two boards
share exactly one solution, which is one matrix product for ALL pairs at once (see gen_allpairs.py).
"""

import os, random, sys, time, itertools, collections, pickle
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from board_utils import ALPHABET
from filter import board_contains_swastika

N = 8


def _perms():
    out = []
    def rec(cols):
        r = len(cols)
        if r == N:
            out.append(tuple(cols)); return
        for c in range(N):
            if c in cols or (cols and abs(c - cols[-1]) <= 1):
                continue
            rec(cols + [c])
    rec([])
    return out


PERMS = _perms()
PIDX = {p: i for i, p in enumerate(PERMS)}      # 5242 of them
U = len(PERMS)

# the 8 symmetries of the grid, acting on a permutation (set of (r, c) cells)
def _tf(g, r, c):
    for _ in range(g & 3):
        r, c = c, N - 1 - r             # rot90
    if g & 4:
        c = N - 1 - c                   # mirror
    return r, c


def _transform_perm(p, g):
    cells = [_tf(g, r, c) for r, c in enumerate(p)]
    cols = [0] * N
    for r, c in cells:
        cols[r] = c
    return tuple(cols)


TPERM = np.array([[PIDX[_transform_perm(p, g)] for p in PERMS] for g in range(8)])   # TPERM[g][i] = index of g(PERMS[i])


# ------------------------------------------------------------- boards
def solutions_idx(grid):
    sols = []
    cols = [0] * N
    def rec(r, uc, ur, prev):
        if r == N:
            sols.append(PIDX[tuple(cols)]); return
        for c in range(N):
            if uc >> c & 1 or (prev is not None and abs(c - prev) <= 1):
                continue
            reg = grid[r * N + c]
            if ur >> reg & 1:
                continue
            cols[r] = c
            rec(r + 1, uc | 1 << c, ur | 1 << reg, c)
    rec(0, 0, 0, None)
    return sols


def gen_rects(rng, balanced=1.0, degenerate=0.2, pick='largest'):
    rects = [(0, 0, N, N)]
    for _ in range(N - 1):
        sp = [r for r in rects if not (r[2] == 1 or r[3] == 1 or (r[2] == 2 and r[3] == 2))]
        if not sp:
            return None
        if pick == 'largest':
            big = max(h * w for _, _, h, w in sp)
            t = rng.choice([r for r in sp if r[2] * r[3] == big])
        elif pick == 'random':
            t = rng.choice(sp)
        else:   # 'weighted': probability proportional to area squared
            t = rng.choices(sp, weights=[(r[2] * r[3]) ** 2 for r in sp])[0]
        r0, c0, h, w = t
        opts = []
        for cut in range(1, h):
            opts.append((('H', cut), balanced if (cut >= 2 and h - cut >= 2) else degenerate))
        for cut in range(1, w):
            opts.append((('V', cut), balanced if (cut >= 2 and w - cut >= 2) else degenerate))
        (ax, cut), = rng.choices([o for o, _ in opts], weights=[w_ for _, w_ in opts])
        rects.remove(t)
        if ax == 'H':
            rects += [(r0, c0, cut, w), (r0 + cut, c0, h - cut, w)]
        else:
            rects += [(r0, c0, h, cut), (r0, c0 + cut, h, w - cut)]
    return rects


def rects_to_grid(rects, rng):
    g = [None] * (N * N)
    order = list(range(N)); rng.shuffle(order)
    for lab, (r0, c0, h, w) in zip(order, rects):
        for r in range(r0, r0 + h):
            for c in range(c0, c0 + w):
                g[r * N + c] = lab
    return g


def canon(boardstr):
    """canonical string under the 8 symmetries and relabeling"""
    best = None
    for g in range(8):
        cells = [None] * (N * N)
        for i, ch in enumerate(boardstr):
            r, c = divmod(i, N)
            r2, c2 = _tf(g, r, c)
            cells[r2 * N + c2] = ch
        m = {}
        s = []
        for ch in cells:
            if ch not in m:
                m[ch] = ALPHABET[len(m)]
            s.append(m[ch])
        s = ''.join(s)
        if best is None or s < best:
            best = s
    return best


def worker(args):
    seed, count, kw = args
    rng = random.Random(seed)
    out = {}
    while len(out) < count:
        rects = gen_rects(rng, **kw)
        if rects is None:
            continue
        g = rects_to_grid(rects, rng)
        s = ''.join(ALPHABET[v] for v in g)
        if board_contains_swastika(s, N):
            continue
        cs = canon(s)
        if cs in out:
            continue
        sol = solutions_idx(g)
        if len(sol) < 2:
            continue
        out[cs] = np.array(sol, dtype=np.int32)
    return out


# ------------------------------------------------------------- turning matches into puzzles
def transform_board(b, g):
    cells = [None] * (N * N)
    for i, ch in enumerate(b):
        r, c = divmod(i, N)
        r2, c2 = _tf(g, r, c)
        cells[r2 * N + c2] = ch
    return ''.join(cells)


def grid_of(b):
    return [ALPHABET.index(ch) for ch in b]


def sol_string(idx):
    p = PERMS[idx]
    return ''.join('x' if p[r] == c else '.' for r in range(N) for c in range(N))


def make_puzzle(bi, bj):
    """given two canonical boards, return (board_1, board_2, solution) for the first orientation of bj with exactly one common solution, else None"""
    si = set(solutions_idx(grid_of(bi)))
    for g in range(8):
        bj2 = transform_board(bj, g)
        common = si & set(solutions_idx(grid_of(bj2)))
        if len(common) == 1:
            return bi, bj2, sol_string(next(iter(common)))
    return None


_SC = None


def make_scorer():
    """CompositeScorer; with env SB_CAP=<tier> only rules up to that tier are used. A capped solve that finishes is identical to the full
    scorer's (rules are tried cheapest-tier-first), and one that stalls is simply 'not <= that tier' -- much cheaper than running the
    Grandmaster lookahead rules on puzzles that need them."""
    from scorer import CompositeScorer
    from scorer.engine import _TIER_RANK
    sc = CompositeScorer()
    cap = os.environ.get("SB_CAP")
    if cap:
        keep = lambda rules: [r for r in rules if _TIER_RANK[r[2]] <= _TIER_RANK[cap]]
        sc.rules_1star, sc.rules_2_star, sc.rules_multi_capped = keep(sc.rules_1star), keep(sc.rules_2_star), keep(sc.rules_multi_capped)
    return sc


def score_job(args):
    global _SC
    from scorer import StarBattlePuzzle
    if _SC is None:
        _SC = make_scorer()
    bi, bj = args
    pz = make_puzzle(bi, bj)
    if pz is None:
        return None
    b1, b2, sol = pz
    p = StarBattlePuzzle(n=N, boards=[b1, b2], solution_str=sol, name='x', stars_per_unit=1)
    solved, score, tier = _SC.solve(p)
    return b1, b2, sol, score, tier


# ------------------------------------------------------------- windmill (non-guillotine) variant
def gen_rects_wm(rng, balanced=1.0, degenerate=0.2):
    """start from a random pinwheel of 5 rectangles, then continue with the usual split-the-largest rule"""
    ra, rb = sorted(rng.sample(range(1, N), 2))
    ca, cb = sorted(rng.sample(range(1, N), 2))
    if rng.random() < 0.5:
        pieces = [(0, ra, 0, cb), (0, rb, cb, N), (rb, N, ca, N), (ra, N, 0, ca), (ra, rb, ca, cb)]
    else:
        pieces = [(0, ra, ca, N), (ra, N, cb, N), (rb, N, 0, cb), (0, rb, 0, ca), (ra, rb, ca, cb)]
    rects = [(r0, c0, r1 - r0, c1 - c0) for r0, r1, c0, c1 in pieces]
    for _ in range(N - 5):
        sp = [r for r in rects if not (r[2] == 1 or r[3] == 1 or (r[2] == 2 and r[3] == 2))]
        if not sp:
            return None
        big = max(h * w for _, _, h, w in sp)
        t = rng.choice([r for r in sp if r[2] * r[3] == big])
        r0, c0, h, w = t
        opts = []
        for cut in range(1, h):
            opts.append((('H', cut), balanced if (cut >= 2 and h - cut >= 2) else degenerate))
        for cut in range(1, w):
            opts.append((('V', cut), balanced if (cut >= 2 and w - cut >= 2) else degenerate))
        (ax, cut), = rng.choices([o for o, _ in opts], weights=[w_ for _, w_ in opts])
        rects.remove(t)
        if ax == 'H':
            rects += [(r0, c0, cut, w), (r0 + cut, c0, h - cut, w)]
        else:
            rects += [(r0, c0, h, cut), (r0, c0 + cut, h, w - cut)]
    return rects


def worker_wm(args):
    seed, count, kw = args
    rng = random.Random(seed)
    out = {}
    tries = 0
    while len(out) < count and tries < count * 40:
        tries += 1
        rects = gen_rects_wm(rng, **kw)
        if rects is None:
            continue
        g = rects_to_grid(rects, rng)
        s = ''.join(ALPHABET[v] for v in g)
        if board_contains_swastika(s, N):
            continue
        cs = canon(s)
        if cs in out:
            continue
        sol = solutions_idx(g)
        if len(sol) < 2:
            continue
        out[cs] = np.array(sol, dtype=np.int32)
    return out


def worker_v(args):
    """args: (seed, count, kind, kwargs)  kind in {'g','wm'}"""
    seed, count, kind, kw = args
    rng = random.Random(seed)
    gen = gen_rects if kind == 'g' else gen_rects_wm
    out = {}
    tries = 0
    while len(out) < count and tries < count * 60:
        tries += 1
        rects = gen(rng, **kw)
        if rects is None:
            continue
        g = rects_to_grid(rects, rng)
        s = ''.join(ALPHABET[v] for v in g)
        if board_contains_swastika(s, N):
            continue
        cs = canon(s)
        if cs in out:
            continue
        sol = solutions_idx(g)
        if len(sol) < 2:
            continue
        out[cs] = np.array(sol, dtype=np.int32)
    return out
