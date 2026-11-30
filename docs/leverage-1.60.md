# Leverage: release 1.59.0 -> 1.60.0

Numbers come from the controller's ratio records (`bin/constance-ratio-report.mjs`)
in `history.jsonl` (kind `ratio`) and the leverage meter (`bin/constance-leverage.mjs`).

## Before: goal f2f4b2b7 (the 1.59 goal)

| Metric | Value |
| --- | --- |
| Free-agent tokens | 709.3M |
| Lead Session spent | 554% across sessions |
| Tokens per 1% of lead Session | 1.28M |
| Decided jobs | 440 (25 sent back) |
| Tokens per job | 1.61M |
| Lead usage per job | 1.26% of a session |
| Steps | 36 (8 planning, 28 review) |
| Idle slot-minutes | 10,256 |
| Average copies running | 6.6 |

## After: goal 7e8a83b0 (the 1.60 goal, snapshot at review step 34)

| Metric | Value |
| --- | --- |
| Free-agent tokens | 101.1M |
| Lead Session spent | 105% |
| Tokens per 1% of lead Session | 963K (target 10M) |
| Decided jobs | ~71 (25 sent back) |
| Tokens per job | ~1.42M |
| Lead usage per job | ~1.48% of a session |
| Steps | 34 (12 planning, 22 review) |

## Honest reading

The 1.60 changes — counting every job including read-only ones
(`(N uncounted)`), `REVIEW_BATCH` 3->5, the ~3M `sizeHint` in
`bin/constance-scorecard.mjs`, and pace-gated steps in
`bin/constance-driverloop.mjs` `decideStep` — landed during this goal, so the
goal mostly ran on the old behaviour. It was a stabilisation goal full of
small test fixes with a high send-back count (many 1-file jobs, because
Devin's guardrail strikes capped job size at 1 file).

Tokens per 1% of lead Session did NOT improve yet: 963K vs 1.28M, and the
target is 10M. The next goal's ratio record in `history.jsonl` (kind `ratio`)
is the first true "after" measurement.
