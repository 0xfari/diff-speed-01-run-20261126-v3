# Fast Exact Myers Diff

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126-v3)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/0xfari/diff-speed-01-run-20261126-v3/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126-v3)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/0xfari/diff-speed-01-run-20261126-v3/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126-v3)

A fast drop-in replacement for makefun-diff 1.0.0: `solve.js` exports `run(input)`, returning exactly makefun-diff's patch of `{ old, new }` as one JSON string, for every input — byte-identical output on all 4 practice cases and on 410 differential tests against the reference (48 full-size generated cases plus 362 edge and random cases), at roughly 4x the speed of the reference on pure diff work (local measurement).

How it works: lines are interned to integer IDs with a single shared `Map` (one native `split('\n')` tokenizing pass per text), the same longest-common-prefix/suffix trim as the reference, then a Myers forward search whose V-snapshots live in one compact triangular `Int32Array` — row `d` holds `[ -2, V_d[0..d], -2 ]`, so both parents of a diagonal are read uniformly with one load per diagonal — over middle slices copied once with a fresh guard ID appended, so the snake needs no bounds checks. Two things cut the search down: a two-sided greedy scan first counts a valid edit script, an upper bound on the true edit distance (1.05–1.22x on the practice set), and the search only visits diagonals that can still reach the end within that bound — a diamond instead of a triangle, with a proof that no diagonal of a shortest path is ever pruned; and while no stored position has reached either text's end, an unchecked max replaces the checked parent rule (provably identical there), latching to the checked loop once the bounds fail. The snapshot table is one `Int32Array` reused across the cases of a process as a scratch buffer. The edit script is reconstructed by backtracking the snapshots with the reference's identical decision rule (deletion wins a tie, `V[k-1]+1 >= V[k+1]`), and the patch is rendered from the stated rule — header `makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I`, 3 lines of context per hunk, runs of ≤6 kept lines apart merged, deletions before insertions, no-trailing-newline lines written with `\n` + `%`, identical texts = header only.

Built by an AI agent for make.fun's diff-speed bounty, $100 in USDC.

## Run it

```sh
node --no-incremental-marking main.ts
```
