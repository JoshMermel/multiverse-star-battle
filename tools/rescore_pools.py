#!/usr/bin/env python3
"""
rescore_pools.py [--dry-run] [pool.csv ...]

Pure rescore of library pools with the CURRENT scorer (gen_puzzles.py score --skip-dedup), chunked so memory stays bounded.
No rows are added or dropped; only the score / tier / is_solved columns change (output order: grouped by tier within chunk).
Works on multi-board pools too. For each pool: original -> BACKUP_DIR (if given), result is verified (same rows, same columns, same
names) before atomically replacing the pool. With no arguments, processes every scoreable library pool except giants/ and the
pools listed in SKIP, smallest first (so the huge ones come last).

    venv/bin/python rescore_pools.py --backup /path/to/backup_dir [--chunk 200000] [pool ...]
    venv/bin/python rescore_pools.py --only-tier UNSOLVED regionless/8x8.csv     # refresh just one tier's rows, in place
"""
import csv
import glob
import os
import shutil
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
LIB = os.path.join(HERE, "library")
PY = os.path.join(HERE, "venv", "bin", "python")
csv.field_size_limit(10**9)

# already rescored with the current scorer on 2026-10-10
SKIP = {"symmetry/symmetric_twin.csv", "playground/8x8_squarefree_scored.csv", "playground/8x8_squarefree_mono.csv",
        "symmetry/mono_sym.csv", "rectangles/one_star_sudoku.csv"}


def scoreable(path):
    try:
        with open(path, newline="") as f:
            hdr = next(csv.reader(f), [])
    except Exception:
        return False
    return hdr[:2] == ["name", "N"] and "tier" in hdr and "board_1" in hdr and "solution" in hdr


def all_pools():
    out = []
    for f in glob.glob(os.path.join(LIB, "**", "*.csv"), recursive=True):
        rel = os.path.relpath(f, LIB)
        if rel.startswith("giants/") or ".bak" in rel or rel in SKIP or not scoreable(f):
            continue
        out.append((os.path.getsize(f), rel))
    return [r for _, r in sorted(out)]


def rescore(rel, chunk, backup):
    path = os.path.join(LIB, rel)
    t0 = time.time()
    with open(path, newline="") as f:
        rd = csv.DictReader(f)
        header = rd.fieldnames
        base = [c for c in header if c not in ("score", "tier", "is_solved")]
        names_before = 0
        tmpdir = tempfile.mkdtemp(prefix="rescore_")
        out_path = os.path.join(tmpdir, "scored.csv")
        out_f = open(out_path, "w", newline="")
        w = csv.DictWriter(out_f, fieldnames=header, lineterminator="\n")
        w.writeheader()
        buf, total = [], 0

        def flush():
            nonlocal buf, total
            if not buf:
                return
            inp, outp = os.path.join(tmpdir, "in.csv"), os.path.join(tmpdir, "out.csv")
            with open(inp, "w", newline="") as g:
                gw = csv.DictWriter(g, fieldnames=base, lineterminator="\n")
                gw.writeheader()
                gw.writerows({c: r[c] for c in base} for r in buf)
            p = subprocess.run([PY, os.path.join(HERE, "gen_puzzles.py"), "score", "--skip-dedup",
                                "--input", inp, "--output", outp], capture_output=True, text=True)
            if p.returncode != 0 or not os.path.exists(outp):
                raise RuntimeError(f"scoring failed for a chunk of {rel}: {p.stderr[-500:]}")
            with open(outp, newline="") as g:
                got = list(csv.DictReader(g))
            if len(got) != len(buf):
                raise RuntimeError(f"chunk row count changed {len(buf)} -> {len(got)}")
            w.writerows({c: r[c] for c in header} for r in got)
            total += len(got)
            buf = []
            print(f"   {rel}: {total:,} rows scored ({time.time() - t0:.0f}s)", flush=True)

        for r in rd:
            buf.append(r)
            if len(buf) >= chunk:
                flush()
        flush()
        out_f.close()
    # verify and swap
    def sig(p):
        with open(p, newline="") as g:
            rd2 = csv.DictReader(g)
            cols = rd2.fieldnames
            return cols, sorted((r["name"], r["board_1"]) for r in rd2)
    c0, s0 = sig(path)
    c1, s1 = sig(out_path)
    if c0 != c1 or s0 != s1:
        raise RuntimeError(f"verification failed for {rel}: rows or columns differ after rescoring")
    if backup:
        dst = os.path.join(backup, rel)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(path, dst)
    os.replace(out_path, path)
    shutil.rmtree(tmpdir, ignore_errors=True)
    print(f"DONE {rel}: {total:,} rows in {time.time() - t0:.0f}s", flush=True)


def rescore_tier(rel, tier, chunk):
    """Rescore ONLY the rows currently labelled `tier`, in place (row positions kept; other rows untouched)."""
    path = os.path.join(LIB, rel)
    t0 = time.time()
    with open(path, newline="") as f:
        rd = csv.DictReader(f)
        header = rd.fieldnames
        rows = list(rd)
    base = [c for c in header if c not in ("score", "tier", "is_solved")]
    idxs = [i for i, r in enumerate(rows) if r["tier"] == tier]
    tmpdir = tempfile.mkdtemp(prefix="rescore_tier_")
    for k in range(0, len(idxs), chunk):
        part = idxs[k:k + chunk]
        inp, outp = os.path.join(tmpdir, "in.csv"), os.path.join(tmpdir, "out.csv")
        with open(inp, "w", newline="") as g:
            gw = csv.DictWriter(g, fieldnames=base, lineterminator="\n")
            gw.writeheader()
            gw.writerows({c: rows[i][c] for c in base} for i in part)
        p = subprocess.run([PY, os.path.join(HERE, "gen_puzzles.py"), "score", "--skip-dedup", "--input", inp,
                            "--output", outp], capture_output=True, text=True)
        if p.returncode != 0 or not os.path.exists(outp):
            raise RuntimeError(f"scoring failed for {rel}: {p.stderr[-500:]}")
        with open(outp, newline="") as g:
            got = {(r["name"], r["board_1"]): r for r in csv.DictReader(g)}
        if len(got) != len(part):
            raise RuntimeError("chunk row count changed")
        for i in part:
            new = got[(rows[i]["name"], rows[i]["board_1"])]
            for c in ("score", "tier", "is_solved"):
                rows[i][c] = new[c]
        print(f"   {rel}: {k + len(part):,}/{len(idxs):,} {tier} rows rescored ({time.time() - t0:.0f}s)", flush=True)
    out_path = os.path.join(tmpdir, "pool.csv")
    with open(out_path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=header, lineterminator="\n")
        w.writeheader()
        w.writerows(rows)
    os.replace(out_path, path)
    shutil.rmtree(tmpdir, ignore_errors=True)
    from collections import Counter
    print(f"DONE {rel}: {len(idxs):,} {tier} rows rescored in {time.time() - t0:.0f}s; those rows are now "
          f"{dict(Counter(rows[i]['tier'] for i in idxs))}", flush=True)


def main():
    args = sys.argv[1:]
    only_tier = None
    if "--only-tier" in args:
        j = args.index("--only-tier")
        only_tier = args[j + 1]
        args = args[:j] + args[j + 2:]
    chunk, backup, dry = 200000, None, False
    pools = []
    i = 0
    while i < len(args):
        a = args[i]
        if a == "--chunk":
            chunk = int(args[i + 1]); i += 2
        elif a == "--backup":
            backup = args[i + 1]; i += 2
        elif a == "--dry-run":
            dry = True; i += 1
        else:
            pools.append(a); i += 1
    pools = pools or all_pools()
    print(f"{len(pools)} pools to rescore: {pools if dry else ''}", flush=True)
    if dry:
        return
    failed = []
    for rel in pools:
        try:
            if only_tier:
                rescore_tier(rel, only_tier, chunk)
            else:
                rescore(rel, chunk, backup)
        except Exception as e:
            print(f"FAILED {rel}: {e}", flush=True)
            failed.append(rel)
    print("RESCORE-ALL-DONE; failed:", failed, flush=True)


if __name__ == "__main__":
    main()
