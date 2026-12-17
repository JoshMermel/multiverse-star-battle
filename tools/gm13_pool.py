"""Build library/three_star/13x13_grandmaster.csv (the pool behind the 13x13_grandmaster book).

Run from tools/.  Candidates: every solved Grandmaster 13x13 3-star pair in the standard, square-free and
Mondrian pools.  A candidate must NOT be "short opening, one crux, easy cleanup": it needs
  * E/T <= MAX_EASY: cells decided by rules up to Expert, as a share of the board, and
  * at least MIN_GM Grandmaster-tier steps in its (lowest-tier-first) solve,
so the Grandmaster-level thinking recurs instead of happening once.  (2026-11-08, Josh's coworker's feedback.)
Per-puzzle metrics are cached in library/three_star/13x13_gm_hardshare.json; delete it after rescoring a source pool.
"""
import csv, json, os, sys
from multiprocessing import Pool
csv.field_size_limit(10**9)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
SRC = {"standard": "library/three_star/13x13.csv",
       "squarefree": "library/playground/sf13_3star_v2_pairs_scored.csv",
       "mondrian": "library/rectangles/mondrian_3star_13_scored.csv"}
CACHE = "library/three_star/13x13_gm_hardshare.json"
MAX_EASY, MIN_GM = 0.25, 2

def metrics(a):
    from scorer import StarBattlePuzzle, CompositeScorer
    from scorer.engine import _TIER_RANK
    fam, r = a
    sc = CompositeScorer(verbose=False)
    bs = [r[c] for c in sorted(c for c in r if c.startswith("board_")) if r[c]]
    p = StarBattlePuzzle(n=13, boards=bs, solution_str=r["solution"], name="x", stars_per_unit=3)
    T = sum(1 for i in range(len(p.grid)) if i not in p.void_cells)
    nd = lambda: sum(1 for i, v in enumerate(p.grid) if v is not None and i not in p.void_cells)
    steps = []
    try:
        while True:
            for f, w, t in sc.rules_multi_capped:
                b = nd()
                if f(p) > 0:
                    steps.append((t, nd() - b)); break
            else:
                break
    except ValueError:
        pass
    cum, easy, seen = 0, None, False
    for t, n in steps:
        if _TIER_RANK[t] > 4 and easy is None: easy = cum   # first step above Expert
        cum += n
    return {"key": fam + ":" + r["name"], "T": T, "E": cum if easy is None else easy,
            "gm": sum(t == "Grandmaster" for t, _ in steps), "solved": nd() >= T}

def gms(fam):
    rd = csv.DictReader(open(SRC[fam], newline=""))
    rows = [r for r in rd if r["N"] == "13" and r["tier"] == "Grandmaster" and r["is_solved"] == "True"]
    return rd.fieldnames, rows

if __name__ == "__main__":
    cache = json.load(open(CACHE)) if os.path.exists(CACHE) else {}
    hdr, allrows = None, []
    for fam in SRC:
        h, rows = gms(fam); hdr = hdr or h
        allrows += [(fam, r) for r in rows]
    todo = [(f, r) for f, r in allrows if f + ":" + r["name"] not in cache]
    if todo:
        print(f"computing metrics for {len(todo)} puzzles ...", flush=True)
        with Pool(5) as pl:
            for m in pl.imap_unordered(metrics, todo, chunksize=4): cache[m["key"]] = m
        json.dump(cache, open(CACHE, "w"))
    chosen = []
    for fam, r in allrows:
        m = cache[fam + ":" + r["name"]]
        if m["solved"] and m["E"] / m["T"] <= MAX_EASY and m["gm"] >= MIN_GM:
            if fam == "mondrian": r["name"] = "mondrian_" + r["name"].split("_")[-1]
            chosen.append((fam, r))
    chosen.sort(key=lambda t: (int(float(t[1]["score"])), t[1]["name"]))
    names = [r["name"] for _, r in chosen]
    print("candidates", len(allrows), "kept", len(chosen), "name collisions", len(names) - len(set(names)))
    for fam in SRC:
        s = sorted(int(float(r["score"])) for f, r in chosen if f == fam)
        print(f"{fam:10s} n={len(s)} min {s[0]} p50 {s[len(s)//2]} max {s[-1]}")
    w = csv.DictWriter(open("library/three_star/13x13_grandmaster.csv", "w", newline=""), fieldnames=hdr, lineterminator="\n")
    w.writeheader(); w.writerows(r for _, r in chosen)
