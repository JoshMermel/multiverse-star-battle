#!/usr/bin/env python3
"""
probe_gen.py <config> <seconds> <out.csv> [workers]

Time-boxed probe of a puzzle-generator family, for estimating how long it takes to grow a library pool:
runs the family on N workers (default 10) for a fixed wall time, dedupes, writes the (unscored) puzzles and
prints the total puzzles/second. Then score the output and tally tiers in the book's ranges:
    venv/bin/python gen_puzzles.py score --skip-dedup --input out.csv --output out_scored.csv
Estimated time to add K in-range puzzles = K / (puzzles_per_second * in_range_fraction_of_all_generated).

Configs: equal9 (9x9 2-star equal-area pairs), venn8, mondrian8, mono13_3 / mono13_3_bias / mono13_3_bias3 (13x13 3-star
mono, small_region_frac 0 / 0.7 / 0.4), pair13_3 / pair13_3_bias / pair13_3_bias3 (13x13 3-star pairs, same), sqfm9_2
(9x9 2-star square-free mono, debox), twin9_2 (9x9 2-star self-twins), diag8 (8x8 diagonal-symmetric twins),
sudoku9 (9x9 1-star puzzles paired with the fixed sudoku-box board; the `not_sudoku` books).
"""
import csv, os, random, sys, time
from concurrent.futures import ProcessPoolExecutor
TOOLS=os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0,TOOLS); os.chdir(TOOLS)

def build(cfg, rows):
    if cfg=='equal9':
        from symmetric_pool_comparator import SymmetricPoolComparator; from voting_district_generator import VotingDistrictGenerator
        return SymmetricPoolComparator(VotingDistrictGenerator(9,stars_per_unit=2),9,rows),9
    if cfg=='venn8':
        from symmetric_pool_comparator import SymmetricPoolComparator; from venn_generator import VennGenerator
        return SymmetricPoolComparator(VennGenerator(8),8,rows),8
    if cfg=='mondrian8':
        from symmetric_pool_comparator import SymmetricPoolComparator; from subdivision_generator import SubdivisionGenerator
        return SymmetricPoolComparator(SubdivisionGenerator(8),8,rows),8
    if cfg=='mono13_3':
        from mono_comparator import MonoComparator; from solution_first_generator import SolutionFirstGenerator
        g=SolutionFirstGenerator(13,stars_per_unit=3,size_variation=0.0,small_region_frac=0.0,small_region_weight=0.02,small_region_weight_max=0.10)
        return MonoComparator(g,13,rows),13
    if cfg=='pair13_3':
        from solution_first_pair_comparator import SolutionFirstPairComparator
        return SolutionFirstPairComparator(13,rows,board_count=2,stars_per_unit=3,size_variation=0.0,small_region_frac=0.0,small_region_weight=0.02,small_region_weight_max=None),13
    if cfg in('mono13_3_bias','mono13_3_bias3'):
        from mono_comparator import MonoComparator; from solution_first_generator import SolutionFirstGenerator
        frac=0.7 if cfg=='mono13_3_bias' else 0.4
        g=SolutionFirstGenerator(13,stars_per_unit=3,size_variation=0.0,small_region_frac=frac,small_region_weight=0.02,small_region_weight_max=0.10)
        return MonoComparator(g,13,rows),13
    if cfg in('pair13_3_bias','pair13_3_bias3'):
        from solution_first_pair_comparator import SolutionFirstPairComparator
        frac=0.7 if cfg=='pair13_3_bias' else 0.4
        return SolutionFirstPairComparator(13,rows,board_count=2,stars_per_unit=3,size_variation=0.0,small_region_frac=frac,small_region_weight=0.02,small_region_weight_max=0.10),13
    if cfg=='sqfm9_2':
        from mono_comparator import MonoComparator; from square_free_debox_generator import SquareFreeDeboxGenerator
        class G(SquareFreeDeboxGenerator):
            def _make_result(self,grid,solutions=None,stars_per_unit=None,min_solutions=None):
                return super()._make_result(grid,solutions=solutions,stars_per_unit=stars_per_unit,min_solutions=1)
        return MonoComparator(G(9,stars_per_unit=2),9,rows),9
    if cfg=='sudoku9':
        from sudoku_comparator import SudokuComparator; from random_generator import RandomGenerator
        return SudokuComparator(RandomGenerator(9,stars_per_unit=1),9,rows),9
    if cfg=='twin9_2':
        from self_comparator import SelfComparator; from random_generator import RandomGenerator
        return SelfComparator(RandomGenerator(9,stars_per_unit=2),9,rows),9
    if cfg=='diag8':
        from self_comparator import SelfComparator; from symmetric_generator import SymmetricGenerator
        return SelfComparator(SymmetricGenerator(8,symmetry_type='diagonal',translation_type='none',stars_per_unit=1),8,rows),8
    raise SystemExit('unknown config '+cfg)

def worker(job):
    cfg,secs,seed=job
    random.seed(seed); rows=[]
    comp,n=build(cfg,rows)
    t0=time.time(); att=0
    while time.time()-t0<secs:
        comp._next_pair(); att+=1
    return rows,att,n

if __name__=='__main__':
    cfg,secs,out=sys.argv[1],float(sys.argv[2]),sys.argv[3]
    W=int(sys.argv[4]) if len(sys.argv)>4 else 10
    t0=time.time()
    with ProcessPoolExecutor(W) as ex: res=list(ex.map(worker,[(cfg,secs,5000+i) for i in range(W)]))
    from puzzle_deduper import PuzzleDeduper
    ded=PuzzleDeduper(); allrows=[]; att=0
    for rows,a,n in res:
        att+=a
        for r in rows:
            bs=[r[k] for k in sorted(k for k in r if k.startswith('board_'))]
            if ded.is_duplicate(bs,n): continue
            ded.register(bs,n); allrows.append(r)
    bcols=sorted(k for k in allrows[0] if k.startswith('board_')) if allrows else ['board_1']
    with open(out,'w',newline='') as f:
        w=csv.DictWriter(f,fieldnames=['name','N']+bcols+['solution'],lineterminator='\n'); w.writeheader()
        for i,r in enumerate(allrows): w.writerow({'name':f'probe_{i}','N':r['N'],**{c:r[c] for c in bcols},'solution':r['solution']})
    wall=time.time()-t0
    print(f'PROBE {cfg}: {len(allrows)} unique puzzles from {att} generation attempts in {secs:.0f}s x {W} workers '
          f'(wall {wall:.0f}s) => {len(allrows)/secs:.3f} puzzles/s total ({len(allrows)/secs/W:.4f}/s/core)',flush=True)
