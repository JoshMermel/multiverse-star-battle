# How to Solve, Part 2 (2★+)

A guide to the solving techniques used by the Hint system on **multi-star** Multiverse Star Battle puzzles (2, 3, or more stars per row, column, and region on every board; no two stars touching, even diagonally).

- New to the game or playing 1★? Start with [How to Solve (1★)](how_to_solve.md).
- Playing a 2★+ regionless book? Jump to [Regionless boards](#regionless) below.
- Curious about difficulty ratings and design notes? See [Difficulty & Design Notes](design.md).

Click any diagram to open that exact puzzle in the game.

---

## Basic rules, generalized

### Only empty cells

<a href="index.html?book=armory2&puzzle=1">
<img src="images/multi_only_empty.svg" width="600" alt="Multi-star only empty"></a>

If a row, column, or region still needs *K* stars and has exactly *K* empty cells left, all of them must be stars. Here, the outlined region on Board 2 needs 1 more star and only H9 is open, so H9 must be a star.

### Adjacency & solved units

<a href="index.html?book=armory2&puzzle=2">
<img src="images/multi_adjacency.svg" width="600" alt="Multi-star adjacency"></a>

Stars still cannot touch each other, even diagonally (here A4 rules out A3, B3, B4, A5, and B5). A row, column, or region only clears its remaining empty cells once it reaches its **full** star quota (2★, 3★, etc.), not after its first star.

---

## Unit placement forced

When a unit still needs *K* stars, look at all valid ways to place *K* non-touching stars in its remaining empty cells:
- Any cell that is a star in **every** valid completion must be a star.
- Any cell that is a star in **no** valid completion — or that touches a star in every valid completion — must be a dot.

<a href="index.html?book=armory2&puzzle=3">
<img src="images/multi_placement_forced_all.svg" width="600" alt="Unit placement forced stars"></a>

**Forced stars:** The outlined 3-cell region on Board 1 (H10, I10, J10) needs 2 stars. The only way to place 2 non-touching stars in three consecutive cells is at both ends, so H10 and J10 must be stars.

<a href="index.html?book=armory2&puzzle=4">
<img src="images/multi_placement_forced_dots.svg" width="600" alt="Unit placement forced dot"></a>

**Forced dots:** The outlined region on Board 2 needs 2 stars. The only cells in it that don't touch C7 are C5 and D5, which touch each other — so at most one star can go there, meaning every valid completion puts a star touching C7. C7 must be a dot.

The Hint system checks completions at three levels of thoroughness:
- **Weak:** checks only adjacency inside the unit.
- **Intermediate:** also rejects completions that would overload another unit on the same board.
- **Strong:** also accounts for regions on all other boards.

<a href="index.html?book=armory2&puzzle=5">
<img src="images/multi_placement_forced_strong.svg" width="600" alt="Strong unit placement forced"></a>

**Strong level:** Accounting for star limits across both boards leaves G3 forced in the outlined region.

---

## Band tiles

Any 2×2 block can hold at most 1 star. If an adjacent pair of rows or columns still needs *K* stars and its empty cells partition cleanly into *K* non-overlapping 2×2 **tiles**, then every tile holds **exactly one star**.

### Single-empty tile

<a href="index.html?book=armory2&puzzle=6">
<img src="images/multi_tile_single_empty.svg" width="600" alt="Tile with one empty cell"></a>

Rows 3 and 4 need 3 stars and split into 3 tiles. The leftmost tile has only one empty cell (C3), so C3 must be a star.

### Two-empty tile dot

<a href="index.html?book=armory2&puzzle=7">
<img src="images/multi_tile_two_empty.svg" width="600" alt="Tile with two empty cells"></a>

Columns G and H need 4 stars and split into 4 tiles. The highlighted tile holds 1 star between two cells that both touch F5, so F5 must be a dot.

### Tile quota fill (single & disjoint)

<a href="index.html?book=armory2&puzzle=8">
<img src="images/multi_tile_quota_fill.svg" width="600" alt="Single tile filling a unit's remaining quota"></a>

**K = 1:** The amber-outlined region still needs 1 star, and a confirmed tile lies completely inside it — ruling out G5.

<a href="index.html?book=armory2&puzzle=9">
<img src="images/multi_tile_disjoint_quota_fill.svg" width="600" alt="Two disjoint tiles filling a region's quota"></a>

**K > 1:** The amber-outlined region on Board 2 needs 2 stars and contains 2 disjoint confirmed tiles, ruling out C8.

### Tile sees too much

<a href="index.html?book=armory2&puzzle=10">
<img src="images/multi_tile_sees_too_much.svg" width="600" alt="Tile sees too much"></a>

Rows 7 and 8 split into 4 tiles. No matter which of the highlighted tile's 3 cells holds its star, placing a star at D6 would conflict (by adjacency or by filling a row/column), so D6 must be a dot.

### Tile bar trapped

<a href="index.html?book=armory2&puzzle=11">
<img src="images/multi_tile_bar_trapped.svg" width="600" alt="Tile bar trapped"></a>

Even an *incomplete* tiling works. Rows 3 and 4 need 4 stars; columns D–I tile into 3 tiles (providing at most 3 stars), so the remaining 1-cell-wide strip (A4, B4, C4) must hold at least 1 star. B5 touches all three, so B5 must be a dot.

### Tile pair quota fill

<a href="index.html?book=armory2&puzzle=12">
<img src="images/multi_tile_pair_quota_fill.svg" width="600" alt="Tiles from separate bands filling a row pair"></a>

Two confirmed tiles from separate column-pairs both sit inside rows 9 and 10, accounting for both stars those rows still need — ruling out A9, B9, A10, and B10.

---

## Region & line tiles

A single region, row, or column needing *K* stars can also be split into *K* non-overlapping 2×2-bounded tiles (each holding exactly 1 star).

<a href="index.html?book=armory2&puzzle=24">
<img src="images/multi_region_tile_dots.svg" width="600" alt="Region tile dots"></a>

**Region tile dots:** The amber-outlined region on Board 2 needs 1 more star, and its remaining empty cells (I4, I5) form one tile — ruling out J4 and J5.

<a href="index.html?book=armory2&puzzle=25">
<img src="images/multi_region_tile_star.svg" width="600" alt="Region tile forced star"></a>

**Region tile star:** The amber-outlined region splits into 2 tiles for its 2 stars; the 1-cell tile at F1 must be a star.

<a href="index.html?book=armory2&puzzle=26">
<img src="images/multi_region_tile_line_fill.svg" width="600" alt="Region tiles filling a column"></a>

**Region tiles filling a line:** Column B needs 2 stars, and two confirmed region tiles (blue and brown) lie completely inside it — ruling out B1 and B2.

Region tiles also support the same **quota fill** and **sees too much** deductions as band tiles:

<a href="index.html?book=armory2&puzzle=32">
<img src="images/multi_unit_tile_quota_fill.svg" width="600" alt="Region tile quota fill"></a>

One region tile accounts for the last star needed by the amber-outlined region, ruling out I4 and G5.

<a href="index.html?book=armory2&puzzle=33">
<img src="images/multi_unit_tile_disjoint_quota_fill.svg" width="600" alt="Two region tiles filling another board's region"></a>

Two disjoint region tiles from Board 2 (blue and brown) both lie inside Board 1's amber-outlined region, accounting for both of its stars and ruling out E1 and I3.

<a href="index.html?book=armory2&puzzle=31">
<img src="images/multi_unit_tile_sees_too_much.svg" width="600" alt="Region tile sees too much"></a>

The amber-outlined region splits into two tiles. In the diagonal tile {D4, C5}, a star at D4 touches E5 and a star at C5 fills row 5 — either way, E5 must be a dot.

---

## Adjacent & disjoint rows/columns

Just like 1★, except you compare **total remaining stars needed** rather than unit counts.

<a href="index.html?book=armory2&puzzle=13">
<img src="images/multi_adjacent_rows.svg" width="600" alt="Adjacent columns matched against regions"></a>

Columns E and F still need the same total number of stars as the outlined regions contained inside them, ruling out E9 and F9.

<a href="index.html?book=armory2&puzzle=14">
<img src="images/multi_disjoint_rows.svg" width="600" alt="Disjoint columns matched against regions"></a>

Non-adjacent columns L and N need 4 stars between them, matched by two 2-star regions on Board 2 confined to those columns — ruling out L4 and L11.

---

## Region/line quota fill & partitions

Even when a region extends outside a row or column, every valid completion of that region may still be guaranteed to place at least *g* stars *inside* that line.

<a href="index.html?book=armory2&puzzle=15">
<img src="images/multi_region_line_quota_fill.svg" width="600" alt="Region/line quota fill"></a>

**Quota fill:** Row 4 (amber) needs 1 more star, and the blue-outlined region always puts at least 1 star in row 4 — so A4 and I4 must be dots.

<a href="index.html?book=armory2&puzzle=16">
<img src="images/multi_region_line_partition.svg" width="600" alt="Region/line partition forced star"></a>

**Partition forced (1 region):** The blue-outlined region must put exactly 1 star in column E (amber), leaving 1 star for the rest of the region. Every valid way to place that remaining star uses G9, so G9 must be a star. *(Partition trapped works the same way for dots: any outside cell touching every candidate on one side of the split must be a dot.)*

<a href="index.html?book=armory2&puzzle=22">
<img src="images/multi_region_line_partition_3regions.svg" width="600" alt="3-region partition forced star"></a>

**Partition forced (multiple regions):** Column E (amber) needs 3 stars, and the blue, brown, and cyan regions each guarantee at least 1 star in it — pinning the cyan region to *exactly* 1 star in column E and 2 stars outside it, which forces D12 to be a star.

<a href="index.html?book=armory2&puzzle=23">
<img src="images/multi_crossboard_region_line_quota_fill.svg" width="600" alt="Cross-board region/line quota fill"></a>

**Cross-board quota fill:** Column I (amber) needs 2 stars. The blue region (Board 1) guarantees at least 1 star in its slice of column I, and the brown region (Board 2) guarantees at least 1 star in a disjoint slice of column I — accounting for both stars and ruling out I4 and I5.

---

## Symmetry & unit-completion deductions

- **Symmetry:** All 1★ symmetry rules (copying stars/dots, mirror-conflict dots, and diagonal parity — using the puzzle's total star count) carry over. The one difference: sharing a row, column, or region with a cell's own symmetric image is only a conflict if that unit has **room for at most 1 more star** (touching its own mirror is still always a conflict).
- **Unit completion satisfies other unit:** If every valid completion of one unit's remaining stars completely fills some other row, column, or region, any cells of that other unit outside the first must be dots.

---

## Cross-board deductions

### Region subset (single & pairs)

<a href="index.html?book=armory2&puzzle=17">
<img src="images/multi_region_subset.svg" width="600" alt="Multi-star region subset"></a>

The blue-outlined region's empty cells all lie inside the brown-outlined region, and both need the same number of stars — ruling out H5 and I5.

<a href="index.html?book=armory2&puzzle=27">
<img src="images/multi_region_subset_expert.svg" width="600" alt="Multi-star region-pair subset"></a>

The same works with pairs of regions on each board needing the same combined star count, ruling out I1 and G6.

### Cross-board partial overlap

<a href="index.html?book=armory2&puzzle=18">
<img src="images/multi_crossboard_partial_overlap.svg" width="600" alt="Multi-star cross-board partial overlap"></a>

Two unsolved regions on different boards share most of their empty cells (cyan). Since both need the same total number of stars, their non-overlapping cells must hold equal star counts. Here every non-overlapping cell on Board 1 touches every non-overlapping cell on Board 2, so neither side can hold a star — C7, D7, C8, and D8 must all be dots.

*(Cross-board pinned regions also generalize directly by comparing summed remaining star need.)*

---

## Partial subsets

If every open cell of unit **A** (blue) lies inside unit **B** (brown), and A needs *fewer* stars than B, then the leftover cells `B \ A` (pink) form an implied region holding exactly `need(B) − need(A)` stars. Just like a drawn region, you can reason about where those stars fit — or, if all open cells of that implied region lie inside another row, column, or region (on any board), use it as a subset to satisfy or further constrain that unit.

<a href="index.html?book=armory2&puzzle=28">
<img src="images/multi_partial_subset.svg" width="800" alt="Partial subset across boards"></a>

Board 3's blue region contributes 1 star to Board 1's brown region (which needs 3), so the pink cells hold 2 stars. Every way to place 2 non-touching stars in the pink cells touches I12, so I12 must be a dot.

<a href="index.html?book=armory2&puzzle=29">
<img src="images/multi_partial_subset_union.svg" width="600" alt="Partial subset with union outer side"></a>

**Union on one side:** Board 2's blue region (2 stars) lies inside row 5 plus a region on Board 1 (brown, 4 stars), leaving 2 stars in the pink cells — forcing a star at I5.

<a href="index.html?book=armory2&puzzle=30">
<img src="images/multi_partial_subset_union_pair.svg" width="600" alt="Partial subset with unions on both sides"></a>

**Unions on both sides:** Rows 8 and 10 (blue, 2 stars) lie inside two regions on Board 2 (brown, 4 stars), leaving 2 stars in the pink cells — every placement touches H8, so H8 must be a dot.

---

## Region pairs & region algebra

### Region pairs

<a href="index.html?book=armory2&puzzle=19">
<img src="images/multi_region_pair.svg" width="600" alt="Multi-star region pair"></a>

Treat two touching regions on the same board as one combined unit holding their summed remaining stars (here 4 stars). Every valid placement puts a star touching I6, so I6 must be a dot.

### Region algebra

Two non-overlapping units **A** and **B** (blue) together hold twice the per-unit star quota; a third unit **C** (brown) lies completely inside A ∪ B and takes one unit's quota, leaving an implied region with one unit's worth of stars in the cyan leftover (which can force placements, rule out adjacent cells, or act as a subset of another row, column, or region).

<a href="index.html?book=armory2&puzzle=20">
<img src="images/multi_region_algebra.svg" width="600" alt="Two regions minus cross-board region"></a>

**Two regions, minus cross-board region:** The brown region takes 2 of the blue pair's 4 stars, leaving 2 stars in the cyan cells — ruling out E6, F8, and H9.

<a href="index.html?book=armory2&puzzle=34">
<img src="images/multi_region_algebra_row_region.svg" width="600" alt="Row and region minus cross-board region"></a>

**Row + region, minus cross-board region:** Row 1 and a Board 1 region (blue, 4 stars), minus Board 2's brown region (2 stars), leave 2 stars in the cyan cells, ruling out B2.

<a href="index.html?book=armory2&puzzle=35">
<img src="images/multi_region_algebra_cols_region.svg" width="600" alt="Two columns minus region"></a>

**Two columns, minus region:** Columns E and F (blue, 4 stars), minus Board 2's brown region (2 stars), leave 2 stars in the cyan cells, ruling out F6.

---

## Lookahead

<a href="index.html?book=armory2&puzzle=21">
<img src="images/multi_lookahead_dots.svg" width="600" alt="Multi-star lookahead dots"></a>

Speculatively place a star at a cell, add only the dots it directly forces (adjacent cells plus any unit that reaches its full star quota), and check if any row, column, or region can no longer fit its remaining stars. Here, a star at A7 leaves the blue-outlined region unable to fit its stars, so A7 must be a dot.

---

<h2 id="regionless">Regionless boards</h2>

On 2★+ regionless boards, every region-based rule drops out (region tiles, region/line quota fill, cross-board rules, region subsets), leaving basic rules, **Unit placement forced** (on rows & columns), **Band tiles** (all variants), **Line tiles**, and **180° rotational symmetry** (from the void mask):

<a href="index.html?book=armory2_regionless&puzzle=3">
<img src="images/regionless2_unit_placement.svg" width="600" alt="Regionless 2-star unit placement forced"></a>

**Unit placement forced:** Row 5's three open cells (C5, D5, E5) need 2 non-touching stars, forcing stars at C5 and E5.

<a href="index.html?book=armory2_regionless&puzzle=9">
<img src="images/regionless2_tile_bar_trapped.svg" width="600" alt="Regionless 2-star tile bar trapped"></a>

**Tile bar trapped:** Columns D and E need 4 stars; three tiles take at most 3, forcing at least 1 star into D5–D7 and ruling out C6.

<a href="index.html?book=armory2_regionless&puzzle=11">
<img src="images/regionless2_rotation_180.svg" width="600" alt="Regionless 2-star 180-degree rotation"></a>

**180° rotational symmetry:** The void mask is 180°-symmetric, so touching rotated cells E5 and F6 must both be dots.

---

## Other Star Battle guides

If you'd like additional walkthroughs of classic (single-board) 2★ Star Battle techniques:

- **[KrazyDad's Two Not Touch (Star Battle)](https://krazydad.com/twonottouch/)** — includes interactive introductory, medium, and advanced 2★ tutorials.
- **[Grandmaster Puzzles — Star Battle Rules & Info](https://www.gmpuzzles.com/blog/2013/01/star-battle-rules-and-info/)** — background, rules, and handcrafted classic Star Battle puzzles.
