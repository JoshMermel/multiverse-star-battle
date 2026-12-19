# How to Solve (1★)

A guide to the solving techniques used by the Hint system on **1-star** Multiverse Star Battle puzzles (one star per row, column, and region on every board, and no two stars touching — even diagonally).

- Playing a 2★ or 3★ book? See [How to Solve, Part 2](how_to_solve2.md).
- Playing a regionless book? Jump to [Regionless boards](#regionless) below.
- Curious about difficulty ratings and design notes? See [Difficulty & Design Notes](design.md).

Click any diagram to open that exact puzzle in the game.

---

## Basic rules

### Only empty cell

<a href="index.html?book=armory&puzzle=1">
<img src="images/only_empty.svg" width="600" alt="Only empty cell"></a>

Every row, column, and region must contain a star. If a region has only one empty cell left — like the 1-cell region at H5 on Board 1 — that cell must be a star.

### Seeing a star

<a href="index.html?book=armory&puzzle=1">
<img src="images/sees_star.svg" width="600" alt="Cells ruled out by a placed star"></a>

Once a star is placed (here at H5), no other star can go in its row, its column, its region on every board, or any of the cells touching it (including diagonally). All of those cells become dots.

*(Fun fact: this entire puzzle can be solved using only these two rules.)*

---

## Notable shapes

### Domino

<a href="index.html?book=armory&puzzle=2">
<img src="images/domino.svg" width="600" alt="Domino elimination"></a>

When a region's only two empty cells are orthogonally adjacent — here A6 and A7 on Board 1 — they form a **domino**. One of the two must hold the region's star, so the rest of column A (and B6, B7, which touch both cells) must be dots.

### Triomino & Sees Too Much

<a href="index.html?book=armory&puzzle=3">
<img src="images/triomino.svg" width="600" alt="Triomino in a row"></a>

Row 3's only empty cells are A3, B3, and C3. A star at B4 would touch all three, leaving row 3 with no room for its star, so B4 must be a dot.

<a href="index.html?book=armory&puzzle=3">
<img src="images/triomino_middle_dot.svg" width="600" alt="Triomino in a column"></a>

On the same puzzle, column D's only open cells are D6, D7, and D8. Both C7 and E7 touch all three, so both must be dots.

<a href="index.html?book=armory&puzzle=4">
<img src="images/sees_too_much.svg" width="600" alt="Sees too much"></a>

The same logic works for regions of any shape. On Board 1, the outlined region's star must go in D2, F1, or G1. Placing a star at any of C1, D1, F2, or G2 would eliminate all three cells (by row, column, or adjacency), so all four must be dots.

---

## Adjacent rows & columns

This technique comes in two flavors:

- **Type A (covered):** If *N* regions cover all empty cells in *N* rows (or columns), those rows use up all *N* regions' stars — so the rest of those regions outside the rows must be dots.
- **Type B (contained):** If *N* regions lie completely inside *N* rows (or columns), those regions supply all *N* stars for the rows — so the rest of those rows outside the regions must be dots.

### One row or column (N = 1)

<a href="index.html?book=armory&puzzle=5">
<img src="images/1_col_A.svg" width="600" alt="1 column covered by 1 region"></a>

**Type A:** On Board 1, column A is completely covered by the outlined region. That region's star must go in column A, so the rest of the region outside column A must be dots.

<a href="index.html?book=armory&puzzle=5">
<img src="images/1_row_B.svg" width="600" alt="1 region contained in 1 row"></a>

**Type B:** On Board 2, the top-left outlined region lies completely inside row 1. Its star satisfies row 1, so the rest of row 1 (D1–H1) must be dots.

### Two or more rows or columns (N ≥ 2)

<a href="index.html?book=armory&puzzle=6">
<img src="images/2_rows_A.svg" width="600" alt="2 rows covered by 2 regions"></a>

**N = 2, Type A:** On Board 2, the two outlined regions cover all of rows 7 and 8. Those two rows need two stars, using up both regions — so the rest of both regions above row 7 must be dots.

<a href="index.html?book=armory&puzzle=6">
<img src="images/2_cols_B.svg" width="600" alt="2 regions contained in 2 columns"></a>

**N = 2, Type B:** On Board 2, the two square regions lie completely inside columns C and D. They supply both stars for those columns, so C5–C8 and D5–D8 must be dots.

<a href="index.html?book=armory&puzzle=7">
<img src="images/3_cols_A.svg" width="600" alt="3 columns covered by 3 regions"></a>

**N = 3, Type A:** Columns F, G, and H on Board 2 are covered by three regions, so every cell of those three regions outside columns F–H must be a dot.

<a href="index.html?book=armory&puzzle=7">
<img src="images/3_cols_B.svg" width="600" alt="3 regions contained in 3 columns"></a>

**N = 3, Type B:** On the same puzzle, three regions on Board 2 lie completely inside columns A, B, and C, ruling out the rest of column C (C2–C6).

<a href="index.html?book=armory&puzzle=8">
<img src="images/many_adjacent_A.svg" width="600" alt="4 columns covered by 4 regions"></a>

<a href="index.html?book=armory&puzzle=8">
<img src="images/many_adjacent_B.svg" width="600" alt="4 regions contained in 4 columns"></a>

**N = 4:** Both views give the exact same dots here — four regions cover columns A–D (Type A), and the remaining four regions sit inside columns E–H (Type B).

---

## Disjoint rows & columns

The exact same counting logic works even when the rows or columns aren't adjacent.

<a href="index.html?book=armory&puzzle=9">
<img src="images/2_disjoint_A.svg" width="600" alt="2 disjoint rows covered by 2 regions"></a>

Rows 1 and 3 are covered by the two outlined regions on Board 2, so the rest of those regions must be dots.

<a href="index.html?book=armory&puzzle=10">
<img src="images/2_disjoint_B.svg" width="600" alt="2 regions contained in 2 disjoint rows"></a>

Two regions on Board 2 have all their empty cells inside rows 2 and 4, ruling out the rest of row 4.

<a href="index.html?book=armory&puzzle=11">
<img src="images/3_disjoint_rows_A.svg" width="600" alt="3 disjoint rows covered by 3 regions"></a>

Rows 1, 2, and 4 only touch three outlined regions on Board 1, so those regions' remaining cells (B3 and E3) must be dots.

<a href="index.html?book=armory&puzzle=12">
<img src="images/3_disjoint_cols_B.svg" width="600" alt="3 regions contained in 3 disjoint columns"></a>

Three outlined regions on Board 2 lie completely inside columns C, E, and H, ruling out C7.

---

## Row/column line sync

This variant doesn't use regions at all — just rows against columns.

<a href="index.html?book=armory&puzzle=13">
<img src="images/row_col_line_sync.svg" width="600" alt="Row/column line sync"></a>

Columns D and G still need 2 stars, and all of their empty cells (D3, D4, G3, G4) lie inside rows 3 and 4. Since rows 3 and 4 also need 2 stars, columns D and G supply both of them — so B3, A4, and B4 must be dots.

---

## Tiles

Every cell in a 2×2 block touches every other cell in that block, so a 2×2 block can hold **at most one star**.

Look at any pair of adjacent rows or columns that still needs *K* stars. If all of its empty cells can be partitioned into *K* non-overlapping 2×2 blocks (**tiles**), then every single tile must hold **exactly one star**. Once a tile is confirmed, it behaves just like a drawn region.

### Tile domino

<a href="index.html?book=armory&puzzle=14">
<img src="images/tile_domino.svg" width="600" alt="Tile domino"></a>

Columns E and F still need 2 stars and split cleanly into 2 tiles. The top tile has only two empty cells left, E3 and F3 — a domino along row 3 — which rules out C3.

### Tile sees too much

<a href="index.html?book=armory&puzzle=15">
<img src="images/tile_sees_too_much.svg" width="600" alt="Tile sees too much"></a>

Rows 5 and 6 split into 2 tiles. The left tile's star must go in C5, C6, or D5; C4 conflicts with all three, so C4 must be a dot.

### Tile inside a region

<a href="index.html?book=armory&puzzle=16">
<img src="images/tile_region_subset.svg" width="600" alt="Tile inside a region"></a>

Rows 5 and 6 split into 2 tiles, and the left tile {C5, D5, D6} lies completely inside the outlined region on Board 2. That tile's star satisfies the region, so B7 and B8 must be dots.

### Tiles filling a perpendicular pair

<a href="index.html?book=armory&puzzle=17">
<img src="images/tile_pair_quota_fill.svg" width="600" alt="Two tiles filling a column pair"></a>

Confirmed tiles from separate row-pairs can combine. Here, one tile from rows 2–3 and one from rows 6–7 both lie inside columns F and G. Together they supply both stars for columns F and G, ruling out F4, G1, G4, and G5.

---

## Symmetry

Whenever a puzzle's boards are symmetric under a diagonal reflection or 180° rotation — either because each board is self-symmetric, or because the boards are symmetric images of one another — the unique solution must have that same symmetry (otherwise transforming the solution would produce a second valid solution).

### Diagonal symmetry

<a href="index.html?book=armory&puzzle=18">
<img src="images/main_diagonal_fill.svg" width="600" alt="Copy dots across main diagonal"></a>

Because the solution is symmetric across the main diagonal (↘), any known star or dot can be copied straight across to its reflection.

<a href="index.html?book=armory&puzzle=19">
<img src="images/self_diag_2.svg" width="600" alt="Cross-board diagonal mirror copy"></a>

The same holds when Board 1 and Board 2 are diagonal reflections of each other: a dot at A4 immediately forces a dot at D1.

<a href="index.html?book=armory&puzzle=19">
<img src="images/self_diag_1.svg" width="600" alt="Cells conflicting with their own diagonal reflection"></a>

Taking it one step further: any cell that touches or shares a row, column, or region with its own reflection cannot hold a star (since both would have to be stars). For example, A3 and C1 are reflections of each other in the same region, so both must be dots.

<a href="index.html?book=armory&puzzle=20">
<img src="images/both_diag.svg" width="600" alt="Both boards diagonally self-symmetric"></a>

The same rules apply when both boards are individually symmetric across a diagonal.

### Diagonal parity

Off-diagonal stars always come in symmetric pairs (one on each side of the diagonal), so there is always an *even* number of stars off the diagonal. That means the number of stars **on** the diagonal must have the same parity (even or odd) as the board size *N*.

<a href="index.html?book=armory&puzzle=21">
<img src="images/diagonal_parity_one_empty.svg" width="600" alt="Diagonal parity forcing a star"></a>

This 8×8 puzzle is symmetric across the main diagonal (↘), so the diagonal needs an even number of stars. It currently has 1 star and only one empty cell left (C3), so C3 must be a star.

<a href="index.html?book=armory&puzzle=22">
<img src="images/diagonal_parity_two_empty.svg" width="600" alt="Diagonal parity forcing two dots"></a>

This 8×8 puzzle is symmetric across the anti-diagonal (↙) and already has 2 stars (even) on it. Only C6 and B7 remain empty on the diagonal, and they touch each other — so they can't *both* be stars, and adding just one star would make the diagonal count odd. Neither can be a star, so both must be dots.

### 180° rotational symmetry

<a href="index.html?book=armory&puzzle=23">
<img src="images/rotation_180_fill.svg" width="600" alt="Copy dots by 180-degree rotation"></a>

<a href="index.html?book=armory&puzzle=24">
<img src="images/self_rot180_1.svg" width="600" alt="Two boards are 180-degree rotations of each other"></a>

When the boards are 180° rotations of each other (or each board is self-symmetric under 180° rotation), every known star or dot can be copied to its 180°-rotated cell.

<a href="index.html?book=armory&puzzle=24">
<img src="images/self_rot180_2.svg" width="600" alt="Cells conflicting with their own 180-degree rotation"></a>

<a href="index.html?book=armory&puzzle=25">
<img src="images/both_rot180.svg" width="600" alt="Both boards 180-degree self-symmetric"></a>

Just like diagonal symmetry, any cell that touches or shares a row, column, or region with its own 180° rotation (such as the center cells D4, E4, D5, E5 on an even board) cannot hold a star.

---

## Cross-board deductions

### Region contains region

<a href="index.html?book=armory&puzzle=26">
<img src="images/region_contains_region.svg" width="600" alt="Region subset across boards"></a>

If all empty cells of a region on one board (blue) lie inside a region on another board (brown), the smaller region's star satisfies the larger region too — so the extra cells of the larger region must be dots.

<a href="index.html?book=armory&puzzle=27">
<img src="images/double_subset.svg" width="600" alt="Pair of regions contained in another pair"></a>

The same logic works for a pair of regions (holding 2 stars) whose empty cells are contained inside another pair of regions.

### Cross-board pinned regions

<a href="index.html?book=armory&puzzle=28">
<img src="images/2_regions_crossboard.svg" width="600" alt="2 regions from different boards pinned in 2 rows"></a>

The bottom-left region on Board 1 and bottom-right region on Board 2 don't overlap, and both lie completely inside rows 7 and 8. Together they supply both stars for rows 7 and 8, so B7–E7 must be dots.

<a href="index.html?book=armory&puzzle=29">
<img src="images/3_regions_crossboard.svg" width="600" alt="3 regions from different boards pinned in 3 columns"></a>

The same works with 3 disjoint regions across boards: here two regions from Board 1 and one from Board 2 all lie inside columns D, E, and F, ruling out D6.

### Partial overlap

<a href="index.html?book=armory&puzzle=30">
<img src="images/partial_overlap.svg" width="600" alt="Partial overlap across boards"></a>

The blue-outlined region on Board 1 and brown-outlined region on Board 2 share B5, C5, and D5 (shaded cyan), with only D3 outside on Board 1 and D7 outside on Board 2. If you put a star in D3, the shared cells become dots, forcing a star in D7 — impossible, because D3 and D7 share column D. Both regions must share a star in the overlap, so D3 and D7 must be dots.

---

## Region pairs

<a href="index.html?book=armory&puzzle=31">
<img src="images/region_pair.svg" width="600" alt="Touching region pair"></a>

Two touching regions on the same board can be treated as one combined unit holding 2 stars. Here, the two blue-outlined regions on Board 2 have only 4 open cells left; every valid way to place 2 non-touching stars in those 4 cells puts one next to E4, so E4 must be a dot.

---

## Region algebra

Pick two non-overlapping units **A** and **B** (each a row, column, or region; together they hold 2 stars), and a third unit **C** whose open cells all lie inside A ∪ B (reaching into both). Since C uses 1 of the pair's 2 stars, the leftover cells `(A ∪ B) \ C` form an implied region holding **exactly 1 star**.

You can treat that implied region just like any drawn region — not only to rule out cells that see all of its candidates, but also as a subset of another unit: if all open cells of the implied region lie inside another row, column, or region (on any board), it supplies that unit's star too and rules out the rest of it.

In the diagrams below, **A ∪ B** is outlined in blue, **C** is shaded brown, and the leftover is shaded cyan. (Touching pairs are Expert; non-touching pairs work identically and are Grandmaster.)

<a href="index.html?book=armory&puzzle=32">
<img src="images/region_algebra.svg" width="600" alt="Row and region minus column"></a>

**Row + region, minus column:** Row 2 and the bottom-left region on Board 1 (blue) hold 2 stars. Column A (brown) has its only open cells inside that pair, taking 1 star and leaving 1 star for the cyan cells. D6 conflicts with all open cyan cells, so D6 must be a dot.

<a href="index.html?book=armory&puzzle=39">
<img src="images/region_algebra_regions_region.svg" width="600" alt="Two regions minus cross-board region"></a>

**Two regions, minus cross-board region:** Two Board 1 regions (blue) hold 2 stars; the brown region on Board 2 sits inside them, leaving 1 star in the cyan cells (A1, B1, C3, C4). C1 conflicts with all four, so C1 must be a dot.

<a href="index.html?book=armory&puzzle=40">
<img src="images/region_algebra_row_region.svg" width="600" alt="Row and region minus cross-board region"></a>

**Row + region, minus cross-board region:** Row 5 and a Board 2 region (blue), minus the brown Board 1 region, leave 1 star in C3, D3, C5, and D5. C4 touches all four, so C4 must be a dot.

<a href="index.html?book=armory&puzzle=41">
<img src="images/region_algebra_rows_region.svg" width="600" alt="Two rows minus region"></a>

**Two rows, minus region:** Rows 1 and 2 (blue), minus the brown Board 1 region (open at C1 and E2), leave 1 star in B1 and A2. B3 conflicts with both, so B3 must be a dot.

---

## Lookahead

### Half-stage lookahead

Speculatively place a star in one cell, mark the dots it immediately forces (its row, column, neighbors, and region(s)), and check if any unit is left with no open cells.

<a href="index.html?book=armory&puzzle=33">
<img src="images/half_lookahead.svg" width="600" alt="Single-board half-stage lookahead"></a>

**Single-board:** A star at A3 leaves the blue-outlined region on Board 1 with no open cells, so A3 must be a dot.

<a href="index.html?book=armory&puzzle=34">
<img src="images/half_lookahead_2.svg" width="600" alt="Cross-board half-stage lookahead"></a>

**Cross-board:** A star at F4 clears column F and its Board 2 region (G4, H3–H5), wiping out every cell of the blue-outlined region on Board 1 — so F4 must be a dot.

### Multi-stage lookahead

If a speculative star doesn't break a unit immediately, follow the chain of forced dots and forced stars until a contradiction appears.

<a href="index.html?book=armory&puzzle=35">
<img src="images/1_lookahead_1.svg" width="600" alt="Multi-stage lookahead candidate"></a>

Consider placing a star at D4:

<a href="index.html?book=armory&puzzle=35">
<img src="images/1_lookahead_2.svg" width="600" alt="Multi-stage lookahead contradiction"></a>

That forces dots at D1, D2, E3, H4, and C6, leaving two regions with one open cell each — forcing stars at both F3 and F6 in column F. Since that's illegal, D4 must be a dot.

---

<h2 id="regionless">Regionless boards</h2>

Regionless puzzles have no drawn regions — only rows, columns, adjacency, and black void squares (which act like permanent dots). Every rule above that doesn't rely on regions works identically here:

- **Works unchanged:** Only empty, Seeing a star, Domino, Triomino, Row/column line sync, Band tiles (domino, sees too much, pair quota fill), Symmetry (using the void layout instead of regions), Region algebra (on rows & columns only), and Multi-stage lookahead.
- **Doesn't apply:** Adjacent/disjoint region sync, Cross-board deductions, Tile-in-region, and Region pairs.

A few examples of how those rules look on regionless boards:

<a href="index.html?book=armory_regionless&puzzle=5">
<img src="images/regionless_line_sync.svg" width="600" alt="Regionless row/column line sync"></a>

**Row/column line sync** replaces region-to-line counting: rows 5 and 8 only have open cells in columns D and H, ruling out D6, H2, and H3.

<a href="index.html?book=armory_regionless&puzzle=8">
<img src="images/regionless_tile_sees_too_much.svg" width="600" alt="Regionless tile sees too much"></a>

**Tiles** work directly around void blocks: columns C and D split into two 2×2 tiles, and the top tile's two diagonal cells rule out B1.

<a href="index.html?book=armory_regionless&puzzle=10">
<img src="images/regionless_diagonal_symmetry.svg" width="600" alt="Regionless diagonal symmetry"></a>

**Symmetry** comes from the void mask itself: this board is symmetric across the main diagonal (↘), so touching mirror cells E4 and D5 must both be dots.

<a href="index.html?book=armory_regionless&puzzle=14">
<img src="images/regionless_region_algebra.svg" width="600" alt="Regionless region algebra"></a>

**Region algebra** uses rows and columns only: rows 2 and 4 (blue) hold 2 stars and column F (brown) sits inside them, leaving 1 star for the four cyan cells — all touched by B3, so B3 must be a dot.

---

## Other Star Battle guides

If you'd like additional walkthroughs of classic (single-board) Star Battle techniques:

- **[KrazyDad's Two Not Touch (Star Battle)](https://krazydad.com/twonottouch/)** — includes interactive introductory, medium, and advanced tutorials (mostly 2★, with many ideas that carry straight over here).
- **[Grandmaster Puzzles — Star Battle Rules & Info](https://www.gmpuzzles.com/blog/2013/01/star-battle-rules-and-info/)** — background, rules, and handcrafted classic Star Battle puzzles.
