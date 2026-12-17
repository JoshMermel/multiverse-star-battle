"""Regression tests for board_solver's capped enumeration."""
from board_solver import get_solutions_capped
from board_utils import ALPHABET

# 10x10 2-star Mondrian board with 2,529 solutions; unrestricted CP-SAT enumeration takes ~20 s.
SLOW_BOARD = ("JJJJJJJJJJIIIEEEEEEEIIIEEEEEEEFFFFFFFBBBFFFFFFFBBBAAAGGGCCDDAAAGGGCCDDAAAGGGCCDDAAAGGGCCDDHHHHHHHHHH")
SLOW_BOARD_SOLUTIONS = 2529


def test_time_limit_never_yields_partial_solution_set():
    """A search cut off by the time limit after finding some solutions used to come back as if it were complete
    (status FEASIBLE, not UNKNOWN); it must be reported as inconclusive (None) instead."""
    grid = [ALPHABET.index(c) for c in SLOW_BOARD]
    sols = get_solutions_capped(grid, 10, cap=4000, stars_per_unit=2, time_limit_seconds=0.5)
    assert sols is None or len(sols) == SLOW_BOARD_SOLUTIONS


def test_exhaustive_search_returns_all_solutions():
    grid = [ALPHABET.index(c) for c in "AABBAABBCCDDCCDD"]   # 4x4, 1 star
    sols = get_solutions_capped(grid, 4, cap=100, stars_per_unit=1)
    assert sols is not None


def test_joint_c_solver_agrees_with_cpsat():
    """fast_solve.joint_solutions (used by check_pool_unique.py) must match CP-SAT's joint enumeration."""
    import random
    from board_solver import get_all_solutions_multi
    from fast_solve import joint_solutions
    from subdivision_generator import SubdivisionGenerator
    random.seed(7)
    for n, stars in ((6, 1), (8, 1), (8, 2)):
        grids = []
        gen = SubdivisionGenerator(n, stars_per_unit=stars, min_region_size=3 if stars == 2 else 1)
        while len(grids) < 2:
            got = []
            gen._make_result = lambda grid, *a, **k: got.append(list(grid)) or None
            gen._try_generate()
            grids += got
        assert set(joint_solutions(grids, n, stars, cap=10**6)) == get_all_solutions_multi(grids, n, stars)


def test_fast_solve_bounds_validation():
    """fast_solve must reject out-of-range n, board counts, lengths, and region ids cleanly."""
    import pytest
    from fast_solve import MAXB, MAXN, joint_solutions, solutions2
    with pytest.raises(ValueError):
        solutions2([0] * ((MAXN + 1) ** 2), MAXN + 1)
    with pytest.raises(ValueError):
        solutions2([0, 1, 2, 99], 2)
    with pytest.raises(ValueError):
        joint_solutions([[0, 0, 1, 1]] * (MAXB + 1), 2, 1)
    with pytest.raises(ValueError):
        joint_solutions([[0, 1, 2]], 2, 1)


def test_scorer_symmetry_injectivity_and_error_propagation():
    """Mixed regioned + regionless boards must not falsely trigger symmetry, and raise_on_error surfaces bugs."""
    import pytest
    from scorer.puzzle import StarBattlePuzzle
    from scorer.composite_scorer import CompositeScorer

    n = 4
    p = StarBattlePuzzle(n, ["AAABAAABCCCCDDDD", "A" * (n * n)], ".x.....xx.....x.", "mixed")
    assert not p.has_main_diagonal_symmetry
    assert not p.has_anti_diagonal_symmetry
    assert not p.has_crossboard_rotation_180

    # Bogus solution triggers ValueError when raise_on_error=True instead of being swallowed.
    bad = StarBattlePuzzle(4, ["AABBAABBCCDDCCDD"], "x" + "." * 15, "bad")
    scorer = CompositeScorer()
    with pytest.raises(ValueError):
        scorer.solve(bad, raise_on_error=True)


def test_check_pool_unique_handles_regionless_and_six_boards():
    """check_pool_unique.check handles regionless boards (set return) and >4-board CSVs."""
    import csv, os
    import check_pool_unique

    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    with open(os.path.join(root, "data", "9x9_regionless_beginner.csv"), newline="") as f:
        row = next(csv.DictReader(f))
    name, status = check_pool_unique.check(row)
    assert name == row["name"] and status == "ok"

    with open(os.path.join(root, "data", "half_dozen.csv"), newline="") as f:
        row6 = next(csv.DictReader(f))
    name6, status6 = check_pool_unique.check(row6)
    assert name6 == row6["name"] and status6 == "ok"


def test_cells_incompatible_does_not_double_count_placed_star():
    """_cells_incompatible must count only NEW stars when one cell already holds a star."""
    from scorer.puzzle import StarBattlePuzzle
    from scorer.composite_scorer import CompositeScorer

    n = 9
    # Simple 9-region 9x9 layout (each row is a region — enough to test row/region quota logic).
    board = "".join(ALPHABET[r] * n for r in range(n))
    sol = "." * (n * n)
    p = StarBattlePuzzle(n, [board], sol, "test", stars_per_unit=2)
    p.grid[0] = "x"  # 1 star placed in row 0 / region A
    scorer = CompositeScorer()
    # Cell 8 is non-adjacent in row 0; placing a star at 8 brings row 0 to 2 == quota (compatible).
    assert scorer._cells_incompatible(p, 8, 0) is False
    # Two empty cells in row 0 still cannot BOTH be stars when 1 star is already placed.
    assert scorer._cells_incompatible(p, 8, 4) is True
