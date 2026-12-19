// Display names and How-to-Solve guide links for every ruleKey in
// _getSingleStarRuleList() and _getMultiStarRuleList().
//
// Each entry is `{ title, doc, anchor }` (all null for non-technique messages
// like error checks, already-solved, and the solution fallback). Anchors match
// the heading slugs doc.html assigns to how_to_solve.md / how_to_solve2.md;
// tests/hint-meta.test.mjs enforces that every ruleKey is covered and every
// anchor exists in its target markdown file.

const NO_META = Object.freeze({ title: null, doc: null, anchor: null });

const DOC_1 = 'how_to_solve.md';
const DOC_2 = 'how_to_solve2.md';

const s1 = (title, anchor) => Object.freeze({ title, doc: DOC_1, anchor });
const s2 = (title, anchor) => Object.freeze({ title, doc: DOC_2, anchor });

export const HINT_META_SINGLE = Object.freeze({
  checkForErrors:           NO_META,
  alreadySolved:            NO_META,
  singleCellRegion:         s1('Only empty cell', 'only-empty-cell'),
  onlyEmpty:                s1('Only empty cell', 'only-empty-cell'),
  excludeAdjacency:         s1('Seeing a star', 'seeing-a-star'),
  excludeSolvedUnit:        s1('Seeing a star', 'seeing-a-star'),
  domino:                   s1('Domino', 'domino'),
  unitSeesTooMuch:          s1('Sees too much', 'triomino-sees-too-much'),
  unitRegionSync1:          s1('One row or column', 'one-row-or-column-n-1'),
  seesTooMuch2:             s1('Sees too much', 'triomino-sees-too-much'),
  seesTooMuch3:             s1('Sees too much', 'triomino-sees-too-much'),
  seesTooMuchAll:           s1('Sees too much', 'triomino-sees-too-much'),
  unitRegionSync2:          s1('Adjacent rows & columns', 'two-or-more-rows-or-columns-n-2'),
  symmetryFill:             s1('Symmetry', 'symmetry'),
  unitRegionSync3:          s1('Adjacent rows & columns', 'two-or-more-rows-or-columns-n-2'),
  disjointUnitRegionSync2:  s1('Disjoint rows & columns', 'disjoint-rows-columns'),
  rowColLineSync2:          s1('Row/column line sync', 'rowcolumn-line-sync'),
  manyRegionsSync:          s1('Adjacent rows & columns', 'two-or-more-rows-or-columns-n-2'),
  regionSubsetSync1:        s1('Region contains region', 'region-contains-region'),
  tileDomino:               s1('Tile domino', 'tile-domino'),
  tileSeesTooMuch:          s1('Tile sees too much', 'tile-sees-too-much'),
  tileRegionSubset:         s1('Tile inside a region', 'tile-inside-a-region'),
  symmetryDeduction:        s1('Symmetry', 'symmetry'),
  longRegionsSync:          s1('Adjacent rows & columns', 'two-or-more-rows-or-columns-n-2'),
  tilePairQuotaFill:        s1('Tiles filling a pair', 'tiles-filling-a-perpendicular-pair'),
  disjointUnitRegionSync3:  s1('Disjoint rows & columns', 'disjoint-rows-columns'),
  crossBoardPinned2:        s1('Cross-board pinned regions', 'cross-board-pinned-regions'),
  rowColLineSync3:          s1('Row/column line sync', 'rowcolumn-line-sync'),
  crossBoardPinned3:        s1('Cross-board pinned regions', 'cross-board-pinned-regions'),
  partialOverlap:           s1('Partial overlap', 'partial-overlap'),
  lookaheadHalfSingleBoard: s1('Half-stage lookahead', 'half-stage-lookahead'),
  lookaheadHalf:            s1('Half-stage lookahead', 'half-stage-lookahead'),
  regionSubsetSync2:        s1('Region contains region', 'region-contains-region'),
  regionPairTileStar:       s1('Region pair', 'region-pairs'),
  regionPairStars:          s1('Region pair', 'region-pairs'),
  regionPairTileDots:       s1('Region pair', 'region-pairs'),
  regionPairDots:           s1('Region pair', 'region-pairs'),
  regionAlgebra:            s1('Region algebra', 'region-algebra'),
  regionAlgebraApart:       s1('Region algebra', 'region-algebra'),
  lookahead1:               s1('Multi-stage lookahead', 'multi-stage-lookahead'),
  lookahead2:               s1('Multi-stage lookahead', 'multi-stage-lookahead'),
  lookahead3:               s1('Multi-stage lookahead', 'multi-stage-lookahead'),
  lookahead8:               s1('Multi-stage lookahead', 'multi-stage-lookahead'),
  fromSolution:             NO_META,
});

export const HINT_META_MULTI = Object.freeze({
  checkForErrors:                                NO_META,
  alreadySolved:                                 NO_META,
  onlyEmpty:                                     s2('Only empty cells', 'only-empty-cells'),
  excludeAdjacency:                              s2('Adjacency', 'adjacency-solved-units'),
  excludeSolvedUnit:                             s2('Solved unit', 'adjacency-solved-units'),
  regionTileStar:                                s2('Region tiles', 'region-line-tiles'),
  lineTileStar:                                  s2('Line tiles', 'region-line-tiles'),
  unitPlacementForcedWeakAll:                    s2('Unit placement forced', 'unit-placement-forced'),
  unitPlacementForcedWeakAny:                    s2('Unit placement forced', 'unit-placement-forced'),
  regionTileDots:                                s2('Region tiles', 'region-line-tiles'),
  lineTileDots:                                  s2('Line tiles', 'region-line-tiles'),
  unitPlacementForcedWeakDots:                   s2('Unit placement forced', 'unit-placement-forced'),
  unitRegionSyncMulti1:                          s2('Adjacent rows & columns', 'adjacent-disjoint-rowscolumns'),
  unitRegionSyncMulti2:                          s2('Adjacent rows & columns', 'adjacent-disjoint-rowscolumns'),
  symmetryFillMulti:                             s2('Symmetry', 'symmetry-unit-completion-deductions'),
  regionLineQuotaFillWeak:                       s2('Region/line quota fill', 'regionline-quota-fill-partitions'),
  regionLinePartitionForcedWeak:                 s2('Region/line partition', 'regionline-quota-fill-partitions'),
  regionLinePartitionTrappedWeak:                s2('Region/line partition', 'regionline-quota-fill-partitions'),
  regionTileLineFill:                            s2('Region tiles', 'region-line-tiles'),
  tileSingleEmpty:                               s2('Single-empty tile', 'single-empty-tile'),
  unitPlacementForcedIntermediateAll:            s2('Unit placement forced', 'unit-placement-forced'),
  unitPlacementForcedIntermediateAny:            s2('Unit placement forced', 'unit-placement-forced'),
  unitPlacementForcedIntermediateDots:           s2('Unit placement forced', 'unit-placement-forced'),
  unitRegionSyncMulti3:                          s2('Adjacent rows & columns', 'adjacent-disjoint-rowscolumns'),
  tileTwoEmptyDot:                               s2('Two-empty tile dot', 'two-empty-tile-dot'),
  regionSubsetHard:                              s2('Region subset', 'region-subset-single-pairs'),
  regionTileLineFillCross:                       s2('Region tiles', 'region-line-tiles'),
  tileQuotaFillSingle:                           s2('Tile quota fill', 'tile-quota-fill-single-disjoint'),
  partialSubset:                                 s2('Partial subset', 'partial-subsets'),
  regionLineQuotaFillIntermediate:               s2('Region/line quota fill', 'regionline-quota-fill-partitions'),
  regionLinePartitionForcedIntermediate:         s2('Region/line partition', 'regionline-quota-fill-partitions'),
  regionLinePartitionTrappedIntermediate:        s2('Region/line partition', 'regionline-quota-fill-partitions'),
  unitRegionSyncMulti4To5:                       s2('Adjacent rows & columns', 'adjacent-disjoint-rowscolumns'),
  unitCompletionSatisfiesOtherUnitIntermediate:  s2('Unit completion', 'symmetry-unit-completion-deductions'),
  tileSeesTooMuchMulti:                          s2('Tile sees too much', 'tile-sees-too-much'),
  symmetryDeductionMulti:                        s2('Symmetry', 'symmetry-unit-completion-deductions'),
  unitRegionSyncMulti6Plus:                      s2('Adjacent rows & columns', 'adjacent-disjoint-rowscolumns'),
  crossBoardPinnedMulti2Row:                     s2('Cross-board pinned regions', 'cross-board-deductions'),
  crossBoardPinnedMulti2Col:                     s2('Cross-board pinned regions', 'cross-board-deductions'),
  unitPlacementForcedStrongAll:                  s2('Unit placement forced', 'unit-placement-forced'),
  unitPlacementForcedStrongAny:                  s2('Unit placement forced', 'unit-placement-forced'),
  unitPlacementForcedStrongDots:                 s2('Unit placement forced', 'unit-placement-forced'),
  tileBarTrapped:                                s2('Tile bar trapped', 'tile-bar-trapped'),
  crossBoardPartialOverlapMulti:                 s2('Partial overlap', 'cross-board-partial-overlap'),
  tileDisjointQuotaFill:                         s2('Tile quota fill', 'tile-quota-fill-single-disjoint'),
  regionLineQuotaFillStrong:                     s2('Region/line quota fill', 'regionline-quota-fill-partitions'),
  regionLinePartitionForcedStrong:               s2('Region/line partition', 'regionline-quota-fill-partitions'),
  regionLinePartitionTrappedStrong:              s2('Region/line partition', 'regionline-quota-fill-partitions'),
  unitCompletionSatisfiesOtherUnitStrong:        s2('Unit completion', 'symmetry-unit-completion-deductions'),
  disjointUnitRegionSyncMulti2:                  s2('Disjoint rows & columns', 'adjacent-disjoint-rowscolumns'),
  tilePairQuotaFill:                             s2('Tile pair quota fill', 'tile-pair-quota-fill'),
  crossBoardPinnedMulti3Row:                     s2('Cross-board pinned regions', 'cross-board-deductions'),
  crossBoardPinnedMulti3Col:                     s2('Cross-board pinned regions', 'cross-board-deductions'),
  regionSubsetExpert:                            s2('Region subset', 'region-subset-single-pairs'),
  regionPairTileStar:                            s2('Region pair', 'region-pairs'),
  regionPairStars:                               s2('Region pair', 'region-pairs'),
  regionPairTileDots:                            s2('Region pair', 'region-pairs'),
  regionPairDots:                                s2('Region pair', 'region-pairs'),
  regionAlgebra:                                 s2('Region algebra', 'region-algebra'),
  lookaheadDotsSingleBoard:                      s2('Lookahead', 'lookahead'),
  partialSubsetUnion:                            s2('Partial subset', 'partial-subsets'),
  regionAlgebraApart:                            s2('Region algebra', 'region-algebra'),
  crossBoardRegionLinePartitionForced:           s2('Region/line partition', 'regionline-quota-fill-partitions'),
  crossBoardRegionLineQuotaFill:                 s2('Region/line quota fill', 'regionline-quota-fill-partitions'),
  tilePairQuotaFillGrandmaster:                  s2('Tile pair quota fill', 'tile-pair-quota-fill'),
  lookaheadDots:                                 s2('Lookahead', 'lookahead'),
  fromSolution:                                  NO_META,
});

export function getHintMeta(ruleKey, starsPerGroup = 1) {
  const table = starsPerGroup === 1 ? HINT_META_SINGLE : HINT_META_MULTI;
  return table[ruleKey] ?? null;
}

// Same heading-slug rule doc.html uses to assign `id`s to rendered markdown
// headings. Exported here so tests can verify every guide anchor resolves.
export function slugifyHeading(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
}
