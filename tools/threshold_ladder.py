#!/usr/bin/env python3
"""
threshold_ladder.py -- derive score thresholds (the Beginner/Medium/Hard/Expert `ranges` of the book recipes) for the single-board
region puzzles, from what the puzzles ask of the solver rather than from raw scores.

THE IDEA.  A puzzle's score is (weight of its Beginner steps) + W, where W is the weight of its non-Beginner steps. The Beginner part just
grows with board size and star count; W is the actual "thinking". The 1-star book bands that were chosen by hand turn out to sit at constant
W per row (W/N), for every board size:

    tier      lower edge      upper edge     (W/N, 1-star books 6x6, 8x8, 12x12)
    Hard      ~10 (1 Hard step)   ~26
    Expert    ~20 (1 Expert step) ~58

so we use that "ladder" for Hard and Expert at every size/star count (`--derive` prints the check against the current 1-star bands). A tier's
band is the score interval over which the *median* W of that tier's pool (rolling median, made monotone) lies between the two ladder
edges.  Medium and Beginner can't be defined this way (at 2+ stars Medium holds ~one Medium step whatever its score; Beginner has no W) so
they use two simple rules that reproduce the hand-picked 1-star bands:

    Medium    lower = 5th percentile of the Medium pool's scores,  upper = min(90th percentile, 1.4 x the new Hard lower edge)
    Beginner  lower = 1st percentile of the Beginner pool,         upper = 0.65 x the Medium pool's median score

For every pool the report shows old band, new band, the work at the new edges, and how many pool puzzles fall in each band against what
the books ask for (SHORT = fewer than wanted, thin = under 1.25x wanted).

    venv/bin/python threshold_ladder.py --derive                 # check the ladder against the 1-star books
    venv/bin/python threshold_ladder.py --propose [--md out.md]  # the old-vs-new table
    options: --samples K (traced puzzles per pool and tier, default 1500)  --workers W  --pools "2* 9x9,3* 13x13"  --cache path

Traces are cached (default library/_threshold_cache.pkl), so re-runs are instant. Giants/other 4+ star pools trace slowly: use a smaller K.
"""
import argparse
import collections
import csv
import os
import pickle
import random
import statistics as st
import sys
import time
from concurrent.futures import ProcessPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
csv.field_size_limit(10**9)
LIB = os.path.join(HERE, "library")

# label -> (pool path under library/, N, stars)
POOLS = {
    "1* 6x6":        ("one_star/puzzles6_scored.csv", 6, 1),
    "1* 8x8":        ("one_star/puzzles8_scored.csv", 8, 1),
    "1* 12x12":      ("one_star/puzzles12.csv", 12, 1),
    "1* 6x6 mono":   ("one_star/mono_6.csv", 6, 1),
    "1* 7x7 daily":  ("one_star/puzzles7_scored.csv", 7, 1),
    "1* 8x8 mono":   ("one_star/mono_8.csv", 8, 1),
    "1* 12x12 mono": ("one_star/mono_12.csv", 12, 1),
    "1* 20x20 mono": ("giants/giant.csv", 20, 1),
    "1* 12x12 heavy": ("one_star/mono_12_heavy.csv", 12, 1),
    "1* 20x20 heavy": ("giants/giant_heavy.csv", 20, 1),
    "1* 20x20 duo":  ("giants/giant_duo.csv", 20, 1),
    "2* 9x9":        ("two_star/9x9.csv", 9, 2),
    "2* 9x9 mono":   ("two_star/9x9_mono.csv", 9, 2),
    "2* 10x10":      ("two_star/puzzles_10.csv", 10, 2),
    "2* 10x10 mono": ("two_star/puzzles_10_mono.csv", 10, 2),
    "2* 14x14":      ("two_star/puzzles_14.csv", 14, 2),
    "2* 14x14 mono": ("two_star/puzzles_14_mono.csv", 14, 2),
    "3* 13x13":      ("three_star/13x13.csv", 13, 3),
    "3* 13x13 mono": ("three_star/13x13_mono.csv", 13, 3),
    "3* 14x14":      ("three_star/14x14.csv", 14, 3),
    "3* 14x14 mono": ("three_star/14x14_mono.csv", 14, 3),
    "4* 17x17":      ("giants/puzzles_17_scored.csv", 17, 4),
    "5* 21x21":      ("giants/puzzles_21_scored.csv", 21, 5),
    "6* 25x25":      ("giants/puzzles_25.csv", 25, 6),
    # multi-board pools: only used by --edges (they share the single-board bands of their size)
    "1* 8x8 twin":   ("symmetry/one_star_twin.csv", 8, 1),
    "1* 6x6 trio":   ("one_star/trip_6.csv", 6, 1),
    "1* 8x8 trio":   ("one_star/trip_8.csv", 8, 1),
    "1* 12x12 trio": ("one_star/trip_12.csv", 12, 1),
    "1* 8x8 venn":   ("playground/venn_scored.csv", 8, 1),
    "1* 8x8 void":   ("playground/void_scored.csv", 8, 1),
    "1* 8x8 voronoi": ("playground/voronoi_scored.csv", 8, 1),
    "1* 8x8 mondrian": ("rectangles/modrian_scored.csv", 8, 1),
    "1* 8x8 not_sudoku": ("rectangles/one_star_sudoku.csv", 8, 1),
    "1* 8x8 sym twin": ("symmetry/symmetric_twin.csv", 8, 1),
    "1* 8x8 half_dozen": ("curiosities/6x_scored.csv", 8, 1),
    "1* 8x8 quadruplets": ("symmetry/quadruplets.csv", 8, 1),
    "1* 8x8 sym trio": ("symmetry/symmetric_trio.csv", 8, 1),
    "1* 8x8 quadrants": ("rectangles/quads_scored.csv", 8, 1),
    "1* 8x8 sqfree": ("playground/8x8_squarefree_scored.csv", 8, 1),
    "1* 8x8 sqfree mono": ("playground/8x8_squarefree_mono.csv", 8, 1),
    "1* 6x6 sqfree": ("playground/6x6_squarefree_scored.csv", 6, 1),
    "2* 9x9 sqfree mono": ("playground/two_star_squarefree_mono_scored.csv", 9, 2),
    "2* 9x9 twin":   ("symmetry/two_star_twin.csv", 9, 2),
    "2* 9x9 sqfree": ("playground/two_star_squarefree.csv", 9, 2),
    "2* 9x9 not_sudoku": ("rectangles/two_star_sudoku.csv", 9, 2),
    # 3-board pools (gen_three_board.py): their own bands, derived with --propose
    "2* 9x9 trio":   ("three_board/9x9_2star.csv", 9, 2),
    "2* 10x10 trio": ("three_board/10x10_2star.csv", 10, 2),
    "2* 14x14 trio": ("three_board/14x14_2star.csv", 14, 2),
    "3* 13x13 trio": ("three_board/13x13_3star.csv", 13, 3),
    "3* 14x14 trio": ("three_board/14x14_3star.csv", 14, 3),
    "4* 17x17 duo": ("giants/17x17_pair.csv", 17, 4),
    "5* 21x21 duo": ("giants/21x21_pair.csv", 21, 5),
    "6* 25x25 duo": ("giants/25x25_pair.csv", 25, 6),
    # regionless (no Medium tier): only used by --edges
    "R 6x6":         ("regionless/6x6.csv", 6, 1),
    "R 8x8":         ("regionless/8x8.csv", 8, 1),
    "R 9x9":         ("regionless/9x9.csv", 9, 2),
    "R 13x13":       ("regionless/13x13.csv", 13, 3),
    "R 17x17":       ("regionless/17x17.csv", 17, 4),
    "RS 8x8 sym":    ("regionless/8x8_true_symmetric_pool.csv", 8, 1),
    "RS 10x10 sym":  ("regionless/10x10_true_symmetric_pool.csv", 10, 2),
    "RC 8x8 comp":   ("regionless/8x8_symmetric_complement.csv", 8, 1),
    "RC 10x10 comp": ("regionless/10x10_symmetric_complement.csv", 10, 2),
}
REFERENCE = ["1* 6x6", "1* 8x8", "1* 12x12"]      # the hand-tuned 1-star books the ladder is read from
TIERS = ("Beginner", "Medium", "Hard", "Expert")


# ------------------------------------------------------------------ tracing
def _job(r):
    from trace_solve import trace_solve
    n = int(r["N"])
    boards = [r[c] for c in sorted(c for c in r if c.startswith("board_"))]
    stars = max(r["solution"][i * n:(i + 1) * n].count("x") for i in range(n)) or 1
    tr = trace_solve(n, boards, r["solution"], stars, uncap_grandmaster=True)[0]
    cnt, wt = collections.Counter(), collections.Counter()
    for e in tr:
        cnt[e[2]] += 1
        wt[e[2]] += e[1]
    return dict(name=r["name"], S=sum(e[1] for e in tr), W=sum(v for k, v in wt.items() if k != "Beginner"),
                cnt=dict(cnt), steps=len(tr))


def read_pool(label):
    path = os.path.join(LIB, POOLS[label][0])
    with open(path, newline="") as f:
        return list(csv.DictReader(f))


def trace_samples(label, rows, tier, k, ex):
    pick = [r for r in rows if r["tier"] == tier]
    random.Random(11).shuffle(pick)
    return list(ex.map(_job, pick[:k], chunksize=4))


def get_traces(labels, k, workers, cache_path, k_by_label=None):
    cache = pickle.load(open(cache_path, "rb")) if os.path.exists(cache_path) else {}
    t0 = time.time()
    with ProcessPoolExecutor(workers) as ex:
        for label in labels:
            rows = None
            kk = (k_by_label or {}).get(label, k)
            for tier in TIERS:
                have = cache.get((label, tier))
                if have is not None and (len(have) >= kk or cache.get((label, tier, "all"))):
                    continue
                if rows is None:
                    rows = read_pool(label)
                got = trace_samples(label, rows, tier, kk, ex)
                avail = sum(1 for r in rows if r["tier"] == tier)
                cache[(label, tier)] = got
                cache[(label, tier, "all")] = len(got) >= avail      # traced every puzzle the pool has
                # merge with what other runs saved meanwhile (several runs may share the cache file)
                disk = pickle.load(open(cache_path, "rb")) if os.path.exists(cache_path) else {}
                disk[(label, tier)] = got
                disk[(label, tier, "all")] = cache[(label, tier, "all")]
                pickle.dump(disk, open(cache_path + ".tmp%d" % os.getpid(), "wb"))
                os.replace(cache_path + ".tmp%d" % os.getpid(), cache_path)
                print(f"  traced {label} {tier}: {len(got)} ({time.time() - t0:.0f}s)", flush=True)
    return cache


# ------------------------------------------------------------------ analysis
def curve(samples, rel=0.10, min_n=30):
    """(grid of scores, monotone smoothed median W): at each grid score x, the median W of the samples within +-rel*x of x (widened to the
    nearest `min_n` samples when that window is sparse), made non-decreasing by a running maximum"""
    F = sorted((s["S"], s["W"]) for s in samples)
    xs_all = [f[0] for f in F]
    lo, hi = F[0][0], F[-1][0]
    xs, ys, m = [], [], 0
    x = max(lo, 1.0)
    import bisect
    while x <= hi:
        i, j = bisect.bisect_left(xs_all, x * (1 - rel)), bisect.bisect_right(xs_all, x * (1 + rel))
        if j - i < min_n:
            c = bisect.bisect_left(xs_all, x)
            i, j = max(0, c - min_n // 2), min(len(F), c + min_n // 2)
        m = max(m, st.median(y for _, y in F[i:j]))
        xs.append(x)
        ys.append(m)
        x *= 1.01
    return xs, ys


def cross(xs, ys, target):
    for x, y in zip(xs, ys):
        if y >= target:
            return x
    return None


def near(samples, s, tier, rel=0.12, min_n=8):
    ch = [f for f in samples if abs(f["S"] - s) <= rel * s]
    if len(ch) < min_n:
        return None
    return st.median(f["W"] for f in ch), st.mean(f["cnt"].get(tier, 0) for f in ch), len(ch)


def pctl(v, p):
    v = sorted(v)
    return v[int(round(p * (len(v) - 1)))]


def current_ranges():
    """pool path (relative to library/) -> {tier: (min, max, count, [book names])}, from the recipes"""
    import build_books
    out = {}
    for spec in build_books.load_specs():
        for seg in spec["segments"]:
            d = out.setdefault(spec["source"], {}).setdefault(seg["tier"], [])
            d.append((seg["min"], seg["max"], seg["count"], spec["out"]))
    return out


# ------------------------------------------------------------------ main modes
def derive(cache):
    cur = current_ranges()
    edges = collections.defaultdict(list)
    print("Work per row (median non-Beginner weight / N) at the current 1-star band edges:")
    print(f"{'pool':10}{'tier':8}{'edge':>5}{'score':>7}{'W':>6}{'W/N':>6}{'#tier steps':>12}{'n':>5}")
    for label in REFERENCE:
        path, N, _ = POOLS[label]
        for tier in ("Medium", "Hard", "Expert"):
            lo, hi = cur[path][tier][0][:2]
            for edge, s in (("lo", lo), ("hi", hi)):
                x = near(cache[(label, tier)], s, tier)
                if x:
                    print(f"{label:10}{tier:8}{edge:>5}{s:7.0f}{x[0]:6.0f}{x[0] / N:6.1f}{x[1]:12.1f}{x[2]:5d}")
                    edges[(tier, edge)].append(x[0] / N)
    print("\nmedian across 6x6 / 8x8 / 12x12 (the ladder):")
    for k, v in sorted(edges.items()):
        print(f"  {k[0]:7} {k[1]}: W/N = {st.median(v):.1f}   (values {', '.join(f'{x:.1f}' for x in v)})")
    return {k: st.median(v) for k, v in edges.items()}


def edges(cache, ladder, labels):
    """W/N (and tier steps) at the current band edges of each pool's books, against the ladder"""
    cur = current_ranges()
    print(f"{'pool':14}{'tier':8}{'edge':>5}{'score':>7}{'W/N':>7}{'ladder':>8}{'#tier':>7}{'n':>5}")
    for label in labels:
        path, N, _ = POOLS[label]
        for tier in ("Hard", "Expert"):
            samp = cache.get((label, tier))
            if not samp or tier not in cur.get(path, {}):
                continue
            lo, hi = cur[path][tier][0][:2]
            for edge, sc in (("lo", lo), ("hi", hi)):
                x = near(samp, sc, tier)
                print(f"{label:14}{tier:8}{edge:>5}{sc:7.0f}" + (f"{x[0] / N:7.1f}{ladder[(tier, edge)]:8.1f}{x[1]:7.1f}{x[2]:5d}" if x else "   (too few samples)"))


def propose(cache, ladder, labels):
    cur = current_ranges()
    rows = []
    for label in labels:
        path, N, stars = POOLS[label]
        pool = read_pool(label)
        by = collections.defaultdict(list)
        for r in pool:
            by[r["tier"]].append(float(r["score"]))
        new = {}
        note = {}
        for tier in ("Hard", "Expert"):
            if len(cache.get((label, tier)) or []) < 30:      # tier absent (or too small) in this pool
                continue
            xs, ys = curve(cache[(label, tier)])
            lo = cross(xs, ys, ladder[(tier, "lo")] * N)
            hi = cross(xs, ys, ladder[(tier, "hi")] * N)
            if lo is None:
                lo = xs[-1]
            new[tier] = (lo, hi)
        for tier in ("Hard", "Expert"):
            if tier not in new:
                continue
            lo, hi = new[tier]
            if hi is None and tier == "Hard" and "Expert" in new:
                hi = 1.2 * new["Expert"][0]          # the ladder's Hard hi / Expert lo is about 1.2
                note[tier] = "ladder upper edge never reached: 1.2 x Expert lo"
            elif hi is None:
                hi = max(by[tier])
                note[tier] = "ladder upper edge never reached: top of pool"
            new[tier] = (lo, hi)
        med = by["Medium"]
        tiers = TIERS
        if med:
            mlo = pctl(med, 0.05)
            mhi = min(pctl(med, 0.90), 1.4 * new["Hard"][0])
            new["Medium"] = (mlo, max(mhi, mlo + 1))
            new["Beginner"] = (pctl(by["Beginner"], 0.01), 0.65 * st.median(med))
        else:                       # regionless pools have no Medium tier: Hard and Expert only
            tiers = tuple(t for t in ("Hard", "Expert") if t in new)
        for tier in tiers:
            lo, hi = new[tier]
            new[tier] = (round(lo / 5) * 5 if lo >= 50 else round(lo), round(hi / 5) * 5 if hi >= 50 else round(hi))
        for tier in tiers:
            old = cur.get(path, {}).get(tier)
            olo, ohi = (old[0][0], old[0][1]) if old else (None, None)
            wanted = {}
            for (a, b, c, book) in (old or []):
                wanted[book] = c
            sc = by[tier]
            n_old = sum(1 for s in sc if olo is not None and olo <= s <= ohi)
            n_new = sum(1 for s in sc if new[tier][0] <= s <= new[tier][1])
            need = max(wanted.values()) if wanted else 0
            samp = cache.get((label, tier))
            ext = None       # when the ladder band is short: widen the upper edge until the pool holds 1.1x the wanted count
            if need and n_new < need:
                lo = new[tier][0]
                inb = sorted(s for s in sc if s >= lo)
                want = int(need * 1.1) + 1
                ext = (lo, round(inb[want - 1] / 5) * 5 + 5) if len(inb) >= want else (lo, None)   # None: even the whole pool above lo is too small
            rec = ext if (ext and ext[1]) else new[tier]
            n_rec = sum(1 for s in sc if rec[0] <= s <= rec[1])
            wk = None
            samp = cache.get((label, tier))
            if samp and tier != "Beginner":
                wk = (near(samp, rec[0], tier, min_n=4), near(samp, rec[1], tier, min_n=4))
            rows.append(dict(label=label, N=N, stars=stars, tier=tier, old=(olo, ohi), ladder=new[tier], rec=rec, widened=bool(ext and ext[1]),
                             n_old=n_old, n_ladder=n_new, n_rec=n_rec, need=need, pool=len(sc), books=sorted(wanted), work=wk,
                             note=note.get(tier, ""), ext=ext))
    return rows


def flag(n, need):
    if not need:
        return ""
    return "SHORT" if n < need else ("thin" if n < 1.25 * need else "")


def render_md(rows):
    out = ["| pool | tier | old band | new band | W/N and #tier steps at new lo / hi | candidates old -> new (pool) | wanted | status old -> new |",
           "|---|---|---|---|---|---|---|---|"]
    last = None
    for r in rows:
        lab = r["label"] if r["label"] != last else ""
        last = r["label"]
        w = ""
        if r["work"] and r["work"][0] and r["work"][1]:
            a, b = r["work"]
            w = f"{a[0] / r['N']:.1f}, {a[1]:.1f} / {b[0] / r['N']:.1f}, {b[1]:.1f}"
        old = f"{r['old'][0]:g}-{r['old'][1]:g}" if r["old"][0] is not None else "-"
        new = f"{r['rec'][0]:g}-{r['rec'][1]:g}" + ("*" if r["widened"] else "")
        if r["ext"] and not r["ext"][1]:
            new += " (short even unbounded)"
        so, sn = flag(r["n_old"], r["need"]) or "ok", flag(r["n_rec"], r["need"]) or "ok"
        out.append(f"| {lab} | {r['tier']} | {old} | {new} | {w} | {r['n_old']} -> {r['n_rec']} ({r['pool']}) | {r['need'] or ''} | {so} -> {sn} |")
    out.append("")
    out.append("`*` = ladder band was short of the wanted count, so the upper edge was widened until the pool holds 1.1x the wanted count.")
    return "\n".join(out)


def render_toml(rows):
    """the proposed bands as [ranges.*] tables, one per pool (named after the pool), listing the books that draw from it"""
    out = ["# Proposed score bands from threshold_ladder.py (see books/THRESHOLDS.md). One table per pool; copy into the recipe's",
           "# [ranges.*] tables (or point a book's `ranges =` at one). Not used by build_books.py as is."]
    by = collections.OrderedDict()
    for r in rows:
        by.setdefault(r["label"], []).append(r)
    for label, rs in by.items():
        books = sorted({b for r in rs for b in r["books"]})
        name = label.replace("* ", "star_").replace(" ", "_")
        out += ["", f"# {label}: " + ", ".join(books), f"[ranges.proposed_{name}]"]
        for r in rs:
            out.append(f"{r['tier']:<9} = [{r['rec'][0]:g}, {r['rec'][1]:g}]" + ("   # widened for supply" if r["widened"] else ""))
    return "\n".join(out) + "\n"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--derive", action="store_true")
    ap.add_argument("--propose", action="store_true")
    ap.add_argument("--edges", action="store_true", help="W/N at the current band edges of the given pools (e.g. the regionless ones)")
    ap.add_argument("--samples", type=int, default=1500)
    ap.add_argument("--slow-samples", type=int, default=300, help="samples for 4+ star pools (slow to trace)")
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 4) - 2))
    ap.add_argument("--pools", default="", help="comma-separated pool labels (default: all)")
    ap.add_argument("--cache", default=os.path.join(LIB, "_threshold_cache.pkl"))
    ap.add_argument("--md", default="")
    ap.add_argument("--toml", default="", help="also write the proposed bands as [ranges.*] tables")
    a = ap.parse_args()
    labels = [x.strip() for x in a.pools.split(",") if x.strip()] or list(POOLS)
    unknown = [x for x in labels if x not in POOLS]
    if unknown:
        sys.exit(f"unknown pool(s) {unknown}; known: {list(POOLS)}")
    need = sorted(set(labels) | set(REFERENCE))
    kb = {l: a.slow_samples for l in need if POOLS[l][2] >= 4 or POOLS[l][1] >= 17}
    cache = get_traces(need, a.samples, a.workers, a.cache, kb)
    ladder = None
    if a.derive or a.propose or a.edges:
        ladder = derive(cache)
    if a.edges:
        print()
        edges(cache, ladder, labels)
    if a.propose:
        rows = propose(cache, ladder, labels)
        md = render_md(rows)
        print("\n" + md)
        if a.md:
            open(a.md, "w").write(md + "\n")
        if a.toml:
            open(a.toml, "w").write(render_toml(rows))
    return 0


if __name__ == "__main__":
    sys.exit(main())
