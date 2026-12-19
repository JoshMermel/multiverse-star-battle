# Difficulty & Design Notes

These are my notes on how Multiverse Star Battle ranks puzzle difficulty, how the hint system grew out of that scorer, and a few open questions I've thought about along the way. For the solving techniques themselves, see [How to Solve (1★)](how_to_solve.md) and [How to Solve, Part 2 (2★+)](how_to_solve2.md).

## Ranking by human-like solving

All of the puzzle books here are built the same way:

1. Generate many more puzzles than I need
2. Rank them by difficulty
3. Filter the big pool down to a smaller book

The goal of the ranking system is to estimate how hard a human will find each puzzle. It does this by solving the way a human does. People look for patterns that let them place dots or stars, and tend to notice simpler patterns before complex ones. Similarly, the scorer walks down an ordered list of techniques sorted by how complex I think each one is. Whenever a technique applies, it places the resulting dots or stars and jumps back to the top of the list.

At the end, I have a trace of a solve path, and I can ask questions like "what was the hardest technique required?" and "how many total steps did it take?"

This isn't an original idea — before starting this project, I was vaguely aware that Sudoku difficulty raters work this way, and I was directly inspired by [KrazyDad's Star Battle video series](https://www.youtube.com/playlist?list=PLgs13YmhqEijgfADBtPesxGGfpykSrFs7).

## The hint system is the ranking system

While building the list of techniques, I constantly had to ask myself: "is there a simpler move than the one the computer chose here?" Reading text traces made that hard to visualize, so I ported the solver to JavaScript and wired it straight into the UI. That became the **Hint** button.

## Branching paths

Often the same technique applies in multiple places on the board, and which one you take can noticeably change how the rest of the solve unfolds. This is especially obvious with lookahead rules, since they're hard to spot and only place a single dot. A lucky lookahead might blow the puzzle wide open; an unlucky one might force several more lookahead steps before things break loose.

So what is the true difficulty of a puzzle like that? One idea would be to run the solver several times, randomizing at decision points, and take the mean or median score across runs.

## Which puzzles are actually good

The scorer outputs both a **score** (overall estimated difficulty) and a **tier** (the hardest rule family required). On an early corpus of 1 million 8×8 puzzles, Beginner ranged from 12–174, Medium from 25–311, Hard from 39–367, Expert from 92–1236, and Grandmaster from 145–3548.

Notice how the [hardest Beginner](index.html?book=armory&puzzle=37) puzzle (score 174) and the [easiest Grandmaster](index.html?book=armory&puzzle=38) puzzle (score 177) end up with almost the same score — what's up with that?! That Beginner puzzle requires a long grind of Beginner-tier moves, each placing only a few dots at a time. That Grandmaster puzzle is trivial except for one crux that requires a Grandmaster-tier technique.

Personally, I don't think either extreme makes for a great book puzzle. A beginner doesn't want a tedious 174-score slog, and someone opening a Grandmaster book doesn't want a trivial puzzle with one isolated spike. When building books, I trim the extremes and sample across the middle of each tier's score range.

## Symmetry rules

Puzzles with structural symmetry (diagonal reflection or 180° rotation) are tricky to grade. Copying marks across by symmetry is scored as a Medium technique, which gives symmetric puzzles a slight score break when it shortcuts a harder step. Spotting cells that conflict with their own symmetric image (or using diagonal parity) sits at the top of Hard — powerful enough to collapse puzzles that would otherwise be much harder, which is why symmetric puzzles get their own dedicated books rather than being mixed into the standard difficulty books.

## Unimplemented techniques

### Both-or-Neither

<a href="index.html?book=armory&puzzle=36">
<img src="images/both_or_neither.svg" width="600" alt="Both-or-Neither example"></a>

This is a technique I've seen a teammate use: point out two cells that must have the same value (either both stars or both dots), notice that making both stars causes a contradiction, and conclude both must be dots.

In this example, look at the two blue-outlined regions on the right of Board 2. They almost fit in columns G and H, except G4 is missing and F3 sticks out into column F. If you put a star at G4, one of those regions' stars gets pushed out of columns G and H into F3. Conversely, if you put a dot at G4, the two regions are confined to columns G and H (or equivalently, columns G and H are covered by those two regions), forcing a dot at F3. Either way, F3 and G4 must match.

Since F3 and G4 touch each other, they can't both be stars — therefore both must be dots. This particular instance resembles partial overlap, but the general pattern works whenever placing both stars triggers any contradiction.

I suspect there are more human-viable techniques I haven't thought of yet — and I still haven't found a symmetry deduction when one board is a 90° rotation of another. If you spot one, let me know!

## Ideas for future scoring improvements

- How early does the first hard rule appear?
- How early is the first star placed?
- Are adjacent rows/columns along a board edge easier to spot than ones in the middle?
- How often does a player have to switch attention between boards?
- Lookahead is untargeted, and a good choice can eliminate the need for others — maybe rules should return a list of candidate inferences and the scorer should sample across them?
