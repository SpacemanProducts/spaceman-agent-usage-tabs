# The Devin-slot metric and the copyable productivity report

Three `bin/` modules measure how well Constance uses her copy slots and turn
that into a report the owner can paste somewhere. All are pure Node ESM with
their own `*.test.mjs`. One part **is** wired in: `constance-statusview.mjs`
records a slot sample on every status beat and reads today's filled percent
for the multi-instance overview row. The `metric.jsonl` scorer itself is
**not** wired in — nothing in a real run writes it (details below).

## What the Devin metric measures

`bin/constance-devinmetric.mjs` watches Constance's Devin copy slots while a
goal runs. Devin is the only worker allowed up to 10 concurrent copies
(`PUBLISHED_MAX` in `constance-ramp.mjs`), so the unit is "slots of 10"
(`SLOTS = 10`, line 44).

### What counts as a filled slot

`sample(state)` turns one plain snapshot of the goal into a record
`{ t, active, limitPaused, running, ready, inReview, max, cause }`. Only jobs
whose `agent` is `"devin"` count (the default; `agent:"*"` counts all agents,
`agent:<id>` one specific one) — line 114.

- `running` = Devin jobs with status `"running"` — lines 118–119.
- `ready` = queued tasks waiting for a slot: an explicit `ready` number or
  array wins, else `readyTasks`, else queue entries with no/`"pending"`/
  `"ready"` status — lines 120–123.
- `inReview` = Devin jobs with status `"finished"` (practice runs, whose
  summary starts `"(practice run"`, are excluded, like the board) —
  lines 124–125.
- `filled = running + ready + inReview` — line 134. `empty = max - filled`,
  floored at 0 — line 135. `max` defaults to 10 — line 112.

### What is left out

- **Limit-paused time counts for nothing.** A span where `limitPaused` is
  true (goal `status === "paused"`, or `pace.mode === "stop"` —
  lines 130–132) is skipped entirely by `summarize` — line 190. It also gets
  its own idle cause: when the snapshot is limit-paused, every empty slot is
  attributed to `limits` — line 62.
- **Inactive time counts for nothing.** `active === false` spans are skipped
  the same way — line 190. `active` comes from the snapshot's `active` flag,
  else goal status `"running"`/`"paused"` counts as active, else it is
  inferred from whether any job or queued task exists — lines 127–129.
- **Gaps are capped.** Each sample's state is weighted only until the next
  sample, and never more than `MAX_GAP_MS` = 2 minutes (line 47) — so a
  sampler that dies does not fabricate filled time — lines 187–189.
- **`held`/`"waiting"` jobs are not filled.** They are not running, ready or
  in review, so they sit in `empty`; they only influence the *cause*
  attribution (below). That is deliberate: a held job waiting on memory or a
  file clash is an idle slot, not a working one.

### The average-running number

`avgRunning` is the time-weighted mean of `running` over the same active,
non-limit-paused time — `runMs += running * dt` at line 197, divided by
`activeMs` at line 205. It answers "how many Devins were actually working on
average", as opposed to `filledPct`, which credits ready and in-review slots
too.

### The headline numbers

`summarize(samples, { from, to })` — lines 177–216 — returns:

- `filledPct` — the share of active time **all** slots were filled
  (`filled >= max` for the whole span) — lines 198, 204.
- `avgRunning` — described above — line 205.
- `idleMinutes` — empty slot-minutes per cause — line 200 accumulates
  `idleSlots * dt/60e3` under the sample's `cause`; line 209 rounds them.
- `activeMinutes`, `samples`, `target: 80`, `aim: 90`, and `success`
  (`filledPct >= 80` and `avgRunning >= 8`) — lines 210–214; `MIN_RUNNING =
  8` at line 49.
- With no usable samples (or no measurable active time) every figure is
  `null` and `note: "not available"` — lines 171–183, 202. Never zeros.

### The idle causes and where each is measured

`CAUSES` (line 43) is the fixed list: `planning`, `review`, `clash`, `empty`,
`ending`, `memory`, `limits`. `dominantCause` (lines 82–104) picks the one
cause reported per sample: an explicit `causes` field on the snapshot wins
(a string, an array — most frequent wins, ties break in `CAUSES` order — or
a `{cause: count}` object), otherwise the inferred counts decide.

When nothing is explicit, `inferCauses` (lines 59–77) attributes each empty
slot in this order, each step capped by the slots still unexplained (`left`):

1. **`limits`** — the whole empty count when the span is limit-paused
   (line 62); otherwise held jobs whose `heldReason`/`reason` matches
   `/limit|cap|copies|not available|reset/` claim one slot each (line 68).
2. **`clash`** — held jobs whose reason matches `/file|clash|overlap/`
   (line 68), plus queue entries flagged `clash` or `blocked === "clash"`
   (line 70).
3. **`memory`** — any held job whose reason matches neither pattern
   defaults to memory (line 68). Held/waiting jobs each claim at most one
   slot.
4. **`ending`** — when the snapshot sets `ending: true`, it claims all
   remaining empty slots (line 71): the goal is winding down, so the idle is
   expected rather than a scheduling failure.
5. **`review`** — the `inReview` count claims that many slots (line 72):
   finished jobs awaiting review hold their files but not a running agent.
6. **`planning`** — when the goal is active but nothing is running, ready,
   in review or held/waiting, all leftover empties are planning — Constance
   is thinking, not stalled (lines 73–74).
7. **`empty`** — whatever is left over is simply an empty queue (line 75);
   it is also the fallback when no cause explains anything (line 103).

## Storage and the "today" view

`addSample(dir, rec)` appends one JSON line to `metric.jsonl` in the state
dir, capped at 20,000 lines (lines 145–152); `readSamples(dir)` reads it
back, skipping torn lines (lines 155–167); `today(dir)` is `summarize()`
over today's samples, local midnight to now (lines 219–223).

## Where the numbers actually come from: simulation, not a real run

Every filled-percent number this module has ever produced comes from a
**test simulation on fake jobs** — there is no real-run measurement yet:

- `bin/constance-fakepool-metric.test.mjs` runs a fake pool (3 instances ×
  20 jobs, 1-second ticks, fake finish times) through the real
  `constance-slotsampler` and `constance-devinmetric` and asserts
  `filledPct >= 80`. With the shared-file pool widened to 32 files it
  measured **86.7%** filled, avgRunning **8.8**, max 10; with 12 shared
  files it measured **74.4%**. Both are simulated numbers on fake data.
- `bin/constance-prove.test.mjs` runs the same scoring path over the real
  pool/branch/worktree naming and likewise asserts `filledPct >= 80` —
  again a simulation.
- `bin/constance-devinmetric.test.mjs` is unit-level: it checks cause
  attribution, counting rules and the "not available" contract on hand-built
  snapshots. No percentages there are measurements of Constance.

What a **real run does record** is `slots.jsonl`: `sampleCopiesRunning()`
in `constance-statusview.mjs` (lines 198–227; the `slotAppend` call is line
216) appends one
`constance-slotsampler` record per status beat — Devin copies' running count,
ready-queued count, in-review count, pool max, whether Constance is running
and whether she is limit-paused. `statusPayload()` then calls
`devinmetric`'s `today()` (line 285) and passes the result to the
multi-instance overview as `metricToday` — but `today()` reads
`metric.jsonl`, and **nothing in a real run calls `addSample()`**, so
`metricToday` is `null` ("not available") until something converts
`slots.jsonl` intervals into metric records the way the tests do by hand.
So: the slot sampler is live, the metric scorer is library + tests only,
and the overview honestly shows "not available" rather than a made-up
number.

## The baseline and the targets

`bin/constance-prodreport.mjs` prints the agreed baseline next to every goal's
numbers:

- **Baseline:** 24% of running time with all slots filled, 2.4 Devins running
  on average out of 10, and 1.5M free tokens per 1% of session spent
  (`BASELINE` in `constance-prodreport.mjs`). Like the metric numbers, these
  are targets/expectations, not a measured live figure.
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

## Tests

- `bin/constance-devinmetric.test.mjs` — unit tests: `sample()` counting
  rules and cause attribution on hand-built snapshots (including explicit
  `causes` winning), `addSample`/`readSamples` metric.jsonl round-trip with
  torn lines skipped, and `summarize()`/`today()` time-weighting,
  exclusions, from/to filtering and the `"not available"` contract.
- `bin/constance-devinmetric.idle.test.mjs` — end-to-end idle-cause checks:
  synthetic snapshots through `sample()` + `summarize()` assert each cause
  (`planning`, `review`, `clash`, `empty`, `ending`, `memory`, `limits`)
  lands in `idleMinutes` as documented, limit-paused/inactive spans count
  for nothing, and gaps over 2 minutes are capped at `MAX_GAP_MS`.

One caveat (job 583 finding): `summarize()` gives **all** idle slots in a
sample to its single dominant cause — `dominantCause` picks one cause per
sample, so `idleMinutes` is a coarse attribution, not a per-slot split.
