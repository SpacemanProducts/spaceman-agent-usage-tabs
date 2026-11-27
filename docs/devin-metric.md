# The Devin-slot metric and the copyable productivity report

Three `bin/` modules measure how well Constance uses her copy slots and turn
that into a report the owner can paste somewhere. All are pure Node ESM with
their own `*.test.mjs`, and as of this writing **not wired into
`bin/constance.mjs` or the panel** (see last section).

## What the Devin metric measures

`bin/constance-devinmetric.mjs` watches Constance's Devin copy slots while a
goal runs. Devin is the only worker allowed up to 10 concurrent copies
(`PUBLISHED_MAX` in `constance-ramp.mjs`), so the unit is "slots of 10".

- `sample(state)` turns one plain snapshot of the goal into a record
  `{ t, active, limitPaused, running, ready, inReview, max, cause }`.
  `running` = jobs actually running, `ready` = queued tasks waiting for a
  slot, `inReview` = finished jobs awaiting review; `filled = running + ready
  + inReview`. `max` defaults to 10 and only `devin` jobs count. `cause`
  names the dominant reason the *empty* slots sit idle — one of
  `planning`, `review`, `clash`, `empty`, `ending`, `memory`, `limits`
  (`CAUSES`); `null` when none are empty. When the snapshot doesn't say,
  causes are inferred from held-job reasons, flagged clashes, the `ending`
  flag and the review backlog; leftover empties are `empty`.
- `addSample(dir, rec)` appends the record to `metric.jsonl` in the state dir
  (capped at 20,000 lines); `readSamples(dir)` reads it back, skipping torn
  lines. `today(dir)` summarizes today's samples.
- `summarize(samples, { from, to })` turns records into numbers. Each sample
  counts until the next one (gaps capped at 2 minutes); inactive and
  limit-paused spans count for nothing. It returns `filledPct` — the share of
  active time **all** slots were filled — `avgRunning`, the time-weighted
  average Devins actually running; `idleMinutes`, empty slot-minutes by
  cause; plus `activeMinutes`, `samples`, `target: 80`, `aim: 90`, and
  `success` (filledPct ≥ 80 and avgRunning ≥ 8).

## The baseline and the targets

`bin/constance-prodreport.mjs` prints the agreed baseline next to every goal's
numbers:

- **Baseline:** 24% of running time with all slots filled, 2.4 Devins running
  on average out of 10, and 1.5M free tokens per 1% of session spent
  (`BASELINE` in `constance-prodreport.mjs`).
- **Targets:** the metric's `target`/`aim` are 80%/90% filled; the report
  compares tokens per 1% of session against `TARGET_PER_PCT = 10M`
  (`bin/constance-productivity.mjs` calls the same bar `FREE_TOKENS_TARGET`,
  raised from 5M).
- **Account honesty:** the session % is the *whole Claude account's* use —
  the owner's own Claude sessions count too, not just Constance's. Every
  emitted text carries `ACCOUNT_NOTE` saying so.

## The copyable productivity report

`bin/constance-prodreport.mjs` builds the plain-text "Constance productivity
report" — the text behind a "Copy productivity report" button (not yet added
to the panel).

- `reportFor(dir, goalId)` reads a Constance state dir: `jobs.json` (the live
  goal), `history.jsonl` (finished goals), `log.jsonl` (route steps, stuck
  flags vs takeovers), `ratio-samples.jsonl` (copies running / idle
  slot-minutes via `constance-ratio-report.mjs`), and `leverage.jsonl`
  (Session points spent). `goalId` picks a history record or the live goal;
  default is the newest finished goal. Stuck flags that never became an Opus
  takeover count as false alarms.
- `report(record, compare, fixes, followUp)` prints a fixed layout capped at
  `MAX_LINES` (59) lines: goal line, copy slots beside the baseline, work
  numbers (jobs, rate, sent back, tokens, tokens per 1% vs the 10M target,
  session % spent, stuck false alarms), the last five goals plus their
  average, top fixes (max 3), follow-ups (max 6).
- **CLI:** `node bin/constance-prodreport.mjs <stateDir> [goalId]` prints the
  report; exit 2 on bad usage, 1 when the state dir has no goal.

`bin/constance-productivity.mjs` is the per-goal record behind it:
`build(inputs)` turns caller-supplied numbers into one
`productivity-<goalId>.json` (jobs/hour, jobs sent back, Devin tokens, Lead
Chef tokens per step, free tokens per 1%, stuck false alarms, plus
passthrough `devinMetric`/`idleCauses`), with `save`/`lastN` for storage and
`compare` scoring each number against the last five same-goal records.

## "Not available" rules

Nothing is ever guessed or zero-filled:

- `summarize()` with no usable samples (or no measurable active time)
  returns every figure `null` and `note: "not available"` — never zeros.
- `build()` puts `null` for any number the caller didn't supply and lists it
  in `missing`; Devin tokens are `0` only when the goal had no Devin jobs at
  all — Devin jobs that reported no tokens make it "can't tell", not 0.
- The report prints `not available` for every missing number and "none
  recorded" / "none." for empty lists.

## What is not wired in yet

Nothing outside the three modules and their tests references them:
`bin/constance.mjs` never calls `sample()`/`addSample()` (so `metric.jsonl`
is never written during a real run) and produces no productivity record or
report; `Panel.qml` has no "Copy productivity report" button;
`bin/constance-improvesteer.mjs` and `bin/constance-selfimprove.mjs` consume
*shapes* like these records but don't import them. The modules are library +
CLI only: the sampler and record writer have no caller yet.

## Simulated check

`bin/constance-fakepool-metric.test.mjs` simulates 3 instances × 20 tasks
through the real `constance-slotsampler` and `constance-devinmetric`
modules and asserts ≥ 80% of running time with all 10 slots filled. With
the shared-file pool widened to 32 files it measured 86.7% (avg 8.8 running,
max 10); with 12 shared files it measured 74.4%. This is a simulation on
fake data, not a live run.
