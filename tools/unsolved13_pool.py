"""Build library/three_star/13x13_unsolved.csv (pool behind the 13x13_unsolved book).  Run from tools/.

UNSOLVED puzzles all look alike to the rule solver ("stuck after N cells"), but they differ a lot in how they
crack once you guess right.  For each low-closure UNSOLVED 13x13 3-star pair we stand at the stuck position,
assume PROBES random undecided cells at their TRUE value, run the rules again, and record
  mean_gain = average share of the remaining board that falls, full = share of probes that finish the puzzle.
Low mean_gain / full == 0  ->  no single lucky guess unlocks the board: a sustained, not one-crux, puzzle.
We keep the stubbornest per family (QUOTA), ordered hardest last (UNSOLVED convention: fewer cells = harder).
(2026-11-08, Josh's coworker's request.)  Metrics cache: library/three_star/13x13_unsolved_probe.json.
"""
import csv, json, os, random, copy, sys
from multiprocessing import Pool
csv.field_size_limit(10**9)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
SRC = {"standard": "library/three_star/13x13.csv",
       "squarefree": "library/playground/sf13_3star_v2_pairs_scored.csv",
       "mondrian": "library/rectangles/mondrian_3star_13_scored.csv"}
CACHE = "library/three_star/13x13_unsolved_probe.json"
MAX_SCORE, PER_FAMILY, PROBES = 25, 120, 12
QUOTA = {"standard": 40, "squarefree": 30, "mondrian": 30}

def probe(a):
    from scorer import StarBattlePuzzle, CompositeScorer
    fam, r = a
    sc = CompositeScorer(verbose=False)
    def run(p):
        try:
            while True:
                for f, w, t in sc.rules_multi_capped:
                    if f(p) > 0: break
                else: return False
        except ValueError: return True
    rng = random.Random(r["name"] + fam)
    bs = [r[c] for c in sorted(c for c in r if c.startswith("board_")) if r[c]]
    p = StarBattlePuzzle(n=13, boards=bs, solution_str=r["solution"], name="x", stars_per_unit=3)
    T = sum(1 for i in range(len(p.grid)) if i not in p.void_cells)
    nd = lambda q: sum(1 for i, v in enumerate(q.grid) if v is not None and i not in q.void_cells)
    run(p); base = nd(p)
    und = [i for i, v in enumerate(p.grid) if v is None and i not in p.void_cells]
    gains = []
    for c in rng.sample(und, min(PROBES, len(und))):
        q = copy.deepcopy(p); q.grid[c] = r["solution"][c]
        if run(q): continue
        gains.append((nd(q) - base) / max(1, T - base))
    return {"key": fam + ":" + r["name"], "score": int(float(r["score"])), "mean_gain": round(sum(gains) / max(1, len(gains)), 3),
            "full": sum(g >= 0.999 for g in gains) / max(1, len(gains))}

if __name__ == "__main__":
    cache = json.load(open(CACHE)) if os.path.exists(CACHE) else {}
    hdr, rows = None, {}
    for fam, f in SRC.items():
        rd = csv.DictReader(open(f, newline="")); hdr = hdr or rd.fieldnames
        rs = [r for r in rd if r["N"] == "13" and r["tier"] == "UNSOLVED" and int(float(r["score"])) <= MAX_SCORE]
        random.Random(7).shuffle(rs)
        for r in rs[:PER_FAMILY]: rows[fam + ":" + r["name"]] = (fam, r)
    todo = [v for k, v in rows.items() if k not in cache]
    if todo:
        print("probing", len(todo), flush=True)
        with Pool(5) as pl:
            for m in pl.imap_unordered(probe, todo, chunksize=2): cache[m["key"]] = m
        json.dump(cache, open(CACHE, "w"))
    chosen = []
    for fam, q in QUOTA.items():
        cand = sorted((cache[k] for k, (f, _) in rows.items() if f == fam), key=lambda m: (m["full"] > 0, m["mean_gain"], m["score"]))
        for m in cand[:q]:
            r = rows[m["key"]][1]
            if fam == "mondrian": r["name"] = "mondrian_" + r["name"].split("_")[-1]
            chosen.append((fam, m, r))
    chosen.sort(key=lambda t: (-t[1]["score"], t[2]["name"]))      # easiest (most cells decided) first, hardest last
    names = [r["name"] for _, _, r in chosen]
    print("kept", len(chosen), "name collisions", len(names) - len(set(names)))
    for fam in QUOTA:
        s = [(m["score"], m["mean_gain"], m["full"]) for f, m, _ in chosen if f == fam]
        print(f"{fam:10s} n={len(s)} score {min(x[0] for x in s)}-{max(x[0] for x in s)} mean_gain {min(x[1] for x in s)}-{max(x[1] for x in s)} max_full {max(x[2] for x in s):.2f}")
    w = csv.DictWriter(open("library/three_star/13x13_unsolved.csv", "w", newline=""), fieldnames=hdr, lineterminator="\n")
    w.writeheader(); w.writerows(r for _, _, r in chosen)
