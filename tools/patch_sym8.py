#!/usr/bin/env python3
"""
patch_sym8.py -- Surgically update the curated `data/8x8_symmetric.csv` book:
  1. Re-score every row using the current 1-star scorer (via rescored library pool + fallback).
  2. Drop D4+board-swap duplicates, non-allowlist rot90 boards, and invalid tiers (e.g. Symmetry).
  3. Trim Hard to [125..275] and Expert to [225..500] (Medium is already [40..190]; Beginner keeps
     its <= 85 cap with no floor trim), replacing each trimmed row from the same suffix (or a
     sibling suffix in the same symmetry group if the exact suffix has no spare in-band candidate).
  4. Insert missing symmetry group 53 (`53a` + `53b`: diag x tmirror) evenly across 8x8 score bands
     (5 Beg / 20 Med / 20 Hard / 5 Exp + hardest GM per sub-file = 10/40/40/10 + 2 GM).
  5. Grandmasters: keep every surviving Grandmaster from the original book (plus any promoted
     Expert->GM), and for each original GM that dropped out of GM (or failed the rot90 filter),
     replace it with the hardest available allowlisted GM from the same suffix (if any exists).
  6. Rebalance back to 800 Beg / 3200 Med / 3200 Hard / 800 Exp:
     - Trims excess Beg / Med / Hard strictly from the historically overrepresented backfill
       groups (39, 41, 26, 50), leaving every hand-thinned group untouched.
     - Replenishes missing Experts from the exact non-backfiller suffixes whose Experts shifted
       down to Hard during rescoring.
  7. Sorts cleanly by (tier, score) and stages to `tools/books_staging/8x8_symmetric.csv`
     (pass `--promote` to copy into `data/8x8_symmetric.csv`).
"""
import argparse
import csv
import os
import random
import shutil
import sys
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

from puzzle_deduper import PuzzleDeduper  # noqa: E402
from scorer import CompositeScorer, StarBattlePuzzle  # noqa: E402
from sym8_book import _canon8, _is_rot90_8, load_cfg  # noqa: E402
from symmetric_allowlists import ALLOWLISTS  # noqa: E402

LIVE = os.path.join(ROOT, "data", "8x8_symmetric.csv")
POOL = os.path.join(HERE, "library", "symmetry", "8x8_symmetric.csv")
STAGED = os.path.join(HERE, "books_staging", "8x8_symmetric.csv")

HEADER = ["name", "N", "board_1", "board_2", "solution", "score", "tier", "is_solved"]
TIER_ORDER = {"Beginner": 0, "Medium": 1, "Hard": 2, "Expert": 3, "Grandmaster": 4}
BANDS = {
    "Beginner": (0, 85),     # Josh: OK dropping bottom floor on Beginner (keeps score 13)
    "Medium": (40, 190),
    "Hard": (125, 275),
    "Expert": (225, 500),
}
TARGETS = {"Beginner": 800, "Medium": 3200, "Hard": 3200, "Expert": 800}
ROT90_ALLOW = {_canon8(b) for b in (set(ALLOWLISTS["rot_90"]) | set(ALLOWLISTS["octo"]))}


def parse_suffix(name):
    parts = name.split("_")
    return parts[-1] if len(parts) >= 3 else "<none>"


def is_bad_rot90(b1, b2):
    return (
        (_is_rot90_8(b1) and _canon8(b1) not in ROT90_ALLOW)
        or (_is_rot90_8(b2) and _canon8(b2) not in ROT90_ALLOW)
    )


def pick_stratified(cands, count, ded, rng):
    """Pick `count` rows evenly across score order from `cands`, skipping D4+swap duplicates."""
    if count <= 0 or not cands:
        return []
    clean = [r for r in cands if not ded.is_duplicate([r["board_1"], r["board_2"]], 8)]
    if not clean:
        return []
    rng.shuffle(clean)
    clean.sort(key=lambda r: int(r["score"]))
    if len(clean) <= count:
        picked = []
        for r in clean:
            if not ded.is_duplicate([r["board_1"], r["board_2"]], 8):
                ded.register([r["board_1"], r["board_2"]], 8)
                picked.append(r)
        return picked

    picked = []
    indices = [int(round((i + 0.5) * len(clean) / count - 0.5)) for i in range(count)]
    used_idx = set()
    for target_i in indices:
        chosen = None
        for offset in range(len(clean)):
            for cand_i in (target_i + offset, target_i - offset):
                if 0 <= cand_i < len(clean) and cand_i not in used_idx:
                    r = clean[cand_i]
                    if not ded.is_duplicate([r["board_1"], r["board_2"]], 8):
                        chosen = (cand_i, r)
                        break
            if chosen is not None:
                break
        if chosen is not None:
            ci, r = chosen
            used_idx.add(ci)
            ded.register([r["board_1"], r["board_2"]], 8)
            picked.append(r)
    return picked


def pick_hardest(cands, ded):
    """Pick the single highest-scoring non-duplicate row from `cands`."""
    ordered = sorted(cands, key=lambda r: (-int(r["score"]), r["name"]))
    for r in ordered:
        if not ded.is_duplicate([r["board_1"], r["board_2"]], 8):
            ded.register([r["board_1"], r["board_2"]], 8)
            return r
    return None


def trim_evenly(rows, group_quotas, file_to_group):
    """Trim specified counts per group evenly across scores within each group."""
    drop_ids = set()
    by_group = defaultdict(list)
    for idx, r in enumerate(rows):
        g = file_to_group.get(parse_suffix(r["name"]), "OTHER")
        by_group[g].append((idx, r))

    for g, need in group_quotas.items():
        if need <= 0:
            continue
        items = sorted(by_group[g], key=lambda x: (int(x[1]["score"]), x[1]["name"]))
        if len(items) <= need:
            drop_ids.update(idx for idx, _ in items)
        else:
            for k in range(need):
                pos = int(round((k + 0.5) * len(items) / need - 0.5))
                drop_ids.add(items[pos][0])

    kept = [r for idx, r in enumerate(rows) if idx not in drop_ids]
    dropped = [r for idx, r in enumerate(rows) if idx in drop_ids]
    return kept, dropped


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--promote", action="store_true", help="Copy staged file to data/8x8_symmetric.csv")
    ap.add_argument("--seed", type=int, default=20261207)
    args = ap.parse_args()

    rng = random.Random(args.seed)
    cfg = load_cfg()
    file_to_group = cfg["file_group"]
    group_files = {g["name"]: list(g["files"].keys()) for g in cfg["group"]}

    with open(LIVE, newline="") as f:
        live_rows = list(csv.DictReader(f))
    with open(POOL, newline="") as f:
        pool_rows = list(csv.DictReader(f))

    pool_by_exact = {(r["board_1"], r["board_2"]): r for r in pool_rows}
    pool_by_suf_tier = defaultdict(list)
    for r in pool_rows:
        if r["tier"] in TIER_ORDER and not is_bad_rot90(r["board_1"], r["board_2"]):
            pool_by_suf_tier[(parse_suffix(r["name"]), r["tier"])].append(r)

    def pool_in_band(suf, tier):
        lo, hi = BANDS[tier]
        return [r for r in pool_by_suf_tier[(suf, tier)] if lo <= int(r["score"]) <= hi]

    # ── Step 1 & 2: Rescore live rows and drop dups / bad rot90 / invalid tiers ──
    scorer = CompositeScorer()
    ded = PuzzleDeduper()
    kept_by_tier = defaultdict(list)
    dropped_dups = 0
    dropped_rot90 = 0
    dropped_bad_tier = 0
    dropped_gm_sufs = []
    lost_expert_by_suf = Counter()
    orig_keys = set()

    for r in live_rows:
        b1, b2 = r["board_1"], r["board_2"]
        suf = parse_suffix(r["name"])
        if ded.is_duplicate([b1, b2], 8):
            dropped_dups += 1
            continue
        if is_bad_rot90(b1, b2):
            dropped_rot90 += 1
            if r["tier"] == "Grandmaster":
                dropped_gm_sufs.append(suf)
            continue
        pr = pool_by_exact.get((b1, b2))
        if pr is not None:
            nt, nsc = pr["tier"], int(pr["score"])
        else:
            p = StarBattlePuzzle(8, [b1, b2], r["solution"], r["name"], stars_per_unit=1)
            ok, nsc, nt = scorer.solve(p, raise_on_error=True)
            if not ok:
                nt = "UNSOLVED"
        if nt not in TIER_ORDER:
            dropped_bad_tier += 1
            if r["tier"] == "Expert":
                lost_expert_by_suf[suf] += 1
            elif r["tier"] == "Grandmaster":
                dropped_gm_sufs.append(suf)
            continue
        if nt != r["tier"]:
            if r["tier"] == "Expert":
                lost_expert_by_suf[suf] += 1
            elif r["tier"] == "Grandmaster":
                dropped_gm_sufs.append(suf)

        ded.register([b1, b2], 8)
        new_r = {
            "name": r["name"],
            "N": "8",
            "board_1": b1,
            "board_2": b2,
            "solution": r["solution"],
            "score": str(nsc),
            "tier": nt,
            "is_solved": "True",
        }
        kept_by_tier[nt].append(new_r)
        orig_keys.add((b1, b2))

    print(
        f"[step1] Live={len(live_rows)} -> kept={sum(len(v) for v in kept_by_tier.values())} "
        f"(dups={dropped_dups}, bad_rot90={dropped_rot90}, bad_tier={dropped_bad_tier})"
    )

    # ── Step 3: Trim out-of-band rows in Beginner/Medium/Hard/Expert & backfill same/sibling suffix ──
    oob_replaced = Counter()
    oob_unreplaced = Counter()
    for tier in ("Beginner", "Medium", "Hard", "Expert"):
        lo, hi = BANDS[tier]
        in_band = []
        oob_rows = []
        for r in kept_by_tier[tier]:
            if lo <= int(r["score"]) <= hi:
                in_band.append(r)
            else:
                oob_rows.append(r)
        kept_by_tier[tier] = in_band

        for r in oob_rows:
            suf = parse_suffix(r["name"])
            # Try exact suffix first, then sibling suffixes in the same symmetry group
            picked = pick_stratified(pool_in_band(suf, tier), 1, ded, rng)
            if not picked:
                g = file_to_group.get(suf)
                if g:
                    for sib in group_files.get(g, []):
                        if sib == suf:
                            continue
                        picked = pick_stratified(pool_in_band(sib, tier), 1, ded, rng)
                        if picked:
                            print(f"  [oob fallback] {tier} {r['name']} ({r['score']}) -> sibling {sib}: {picked[0]['name']} ({picked[0]['score']})")
                            break
            if picked:
                kept_by_tier[tier].extend(picked)
                oob_replaced[tier] += 1
            else:
                oob_unreplaced[tier] += 1
                print(f"  [oob NO REPLACEMENT] {tier} {r['name']} ({r['score']})")
    print(f"[step3] Out-of-band trimmed & replaced: {dict(oob_replaced)} (unreplaced: {dict(oob_unreplaced)})")

    # ── Step 4: Insert missing group 53 (53a + 53b) ──────────────────────────
    added_53 = Counter()
    for suf in ("53a", "53b"):
        for tier, cnt in (("Beginner", 5), ("Medium", 20), ("Hard", 20), ("Expert", 5)):
            picked = pick_stratified(pool_in_band(suf, tier), cnt, ded, rng)
            kept_by_tier[tier].extend(picked)
            added_53[tier] += len(picked)
        gm = pick_hardest(pool_by_suf_tier[(suf, "Grandmaster")], ded)
        if gm is not None:
            kept_by_tier["Grandmaster"].append(gm)
            added_53["Grandmaster"] += 1
            print(f"  [53 GM] {suf}: {gm['name']} (score {gm['score']})")
    print(f"[step4] Inserted group 53 (53a+53b): {dict(added_53)}")

    # ── Step 5: Replace dropped Grandmasters with hardest available same-suffix GM ──
    gm_replaced = []
    gm_missing = []
    for suf in dropped_gm_sufs:
        gm = pick_hardest(pool_by_suf_tier[(suf, "Grandmaster")], ded)
        if gm is not None:
            kept_by_tier["Grandmaster"].append(gm)
            gm_replaced.append((suf, gm["name"], int(gm["score"])))
        else:
            gm_missing.append(suf)
    print(f"[step5] Replaced {len(gm_replaced)} dropped GMs (hardest available): {gm_replaced}")
    print(f"[step5] Dropped GMs with no spare allowlisted GM in same suffix: {gm_missing}")

    # ── Step 6: Surgically rebalance Beg / Med / Hard / Expert back to 800/3200/3200/800 ──
    # Distribute excess evenly across the historically overrepresented backfill groups (39, 41, 26, 50)
    def split_trim(excess, groups):
        base, rem = divmod(excess, len(groups))
        return {g: base + (1 if i < rem else 0) for i, g in enumerate(groups)}

    trim_groups = {
        "Beginner": ["39", "41", "26"],
        "Medium": ["39", "41", "26"],
        "Hard": ["39", "41", "26", "50"],
    }
    trimmed_summary = {}
    for tier, groups in trim_groups.items():
        excess = len(kept_by_tier[tier]) - TARGETS[tier]
        if excess > 0:
            quotas = split_trim(excess, groups)
            kept, dropped = trim_evenly(kept_by_tier[tier], quotas, file_to_group)
            kept_by_tier[tier] = kept
            trimmed_summary[tier] = (len(dropped), quotas)
        else:
            trimmed_summary[tier] = (0, {})
    print(f"[step6a] Trimmed excess from backfillers: {trimmed_summary}")

    exp_need = TARGETS["Expert"] - len(kept_by_tier["Expert"])
    assert exp_need >= 0, f"Unexpected Expert excess: {-exp_need}"
    backfill_groups = {"39", "41", "26", "50"}
    non_bf_losses = sorted(
        [(suf, cnt) for suf, cnt in lost_expert_by_suf.items() if file_to_group.get(suf) not in backfill_groups],
        key=lambda x: (-x[1], x[0]),
    )
    added_exp = Counter()
    remaining = exp_need
    for suf, cnt in non_bf_losses:
        if remaining <= 0:
            break
        take = min(cnt, remaining)
        picked = pick_stratified(pool_in_band(suf, "Expert"), take, ded, rng)
        kept_by_tier["Expert"].extend(picked)
        added_exp[suf] += len(picked)
        remaining -= len(picked)
    if remaining > 0:
        for suf in ("50", "41a", "41b"):
            if remaining <= 0:
                break
            picked = pick_stratified(pool_in_band(suf, "Expert"), remaining, ded, rng)
            kept_by_tier["Expert"].extend(picked)
            added_exp[suf] += len(picked)
            remaining -= len(picked)
    assert remaining == 0, f"Could not fill {remaining} Experts"
    print(f"[step6b] Replenished {exp_need} Experts across {len(added_exp)} suffixes: {dict(added_exp)}")

    # ── Step 7: Assemble, sort cleanly, verify, write staging ────────────────
    out_rows = []
    for tier in ("Beginner", "Medium", "Hard", "Expert", "Grandmaster"):
        trows = kept_by_tier[tier]
        trows.sort(key=lambda r: (int(r["score"]), r["name"]))
        out_rows.extend(trows)

    os.makedirs(os.path.dirname(STAGED), exist_ok=True)
    with open(STAGED, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=HEADER, lineterminator="\n")
        w.writeheader()
        w.writerows(out_rows)

    preserved = sum(1 for r in out_rows if (r["board_1"], r["board_2"]) in orig_keys)
    print(f"\n[done] Staged {len(out_rows):,} rows to {STAGED}")
    print(
        f"  Preserved from original live book: {preserved:,}/{len(out_rows):,} "
        f"({100 * preserved / len(out_rows):.2f}%)"
    )
    for tier in ("Beginner", "Medium", "Hard", "Expert", "Grandmaster"):
        trows = kept_by_tier[tier]
        sc = [int(r["score"]) for r in trows]
        p_t = sum(1 for r in trows if (r["board_1"], r["board_2"]) in orig_keys)
        print(f"  {tier:12s}: {len(trows):4d} rows (preserved {p_t:4d}, new {len(trows)-p_t:3d}) | score {min(sc)}..{max(sc)}")

    if args.promote:
        shutil.copy2(STAGED, LIVE)
        print(f"[promote] Copied {STAGED} -> {LIVE}")


if __name__ == "__main__":
    main()
