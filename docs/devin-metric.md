# The Devin-slot metric and the copyable productivity report

`bin/constance-devinmetric.mjs` measures how full Constance's Devin copy
slots stay while a goal runs and why the empty ones sit idle.
`bin/constance-prodreport.mjs` turns a goal's numbers into the plain-text
"Constance productivity report" behind the panel's "Copy productivity
report" button. Both are pure Node ESM with their own `*.test.mjs`.

## What the metric measures

`sample(state)` turns one plain snapshot into a record
`{ t, active, limitPaused, running, ready, inReview, max, cause }`.
Devin is the only worker allowed up to 20 concurrent copies (the
configured ceiling in `CAPS`, `constance-ramp.mjs`; 10 was Devin's published
limit and 20 is unverified: if Devin refuses more sessions those jobs stay
held and the refusal is logged). The metric's unit is still `SLOTS = 10`; the real `max` passed in is `limitOf("devin")`, which the
`constanceMaxCopies` setting can lower.

- Only jobs whose `agent` is `"devin"` count by default (`agent:"*"`
  counts all, `agent:<id>` one specific agent).
- `running` = Devin jobs with status `"running"` (an explicit `running`
  number on the snapshot overrides the count).
- `ready` = queued tasks waiting for a slot: an explicit `ready` number or
  array wins, else `readyTasks`, else queue entries with no/`"pending"`/
  `"ready"` status.
- `inReview` = Devin jobs with status `"finished"`; practice runs (summary
  starting `"(practice run"`) are excluded, like the board. An explicit
  `inReview` number overrides the count.
- `filled = running + ready + inReview`; `empty = max - filled`, floored
  at 0.
- `held`/`"waiting"` jobs are **not** filled — they only feed the idle
  cause attribution. A held job waiting on memory or a file clash is an
  idle slot, not a working one.

### What counts for nothing

- **Limit-paused spans.** `limitPaused` is true when the snapshot says so,
  else `goal.status === "paused"`, else `pace.mode === "stop"`. Those
  spans are skipped by `summarize` and every empty slot in them is
  attributed to `limits`.
- **Inactive spans.** `active === false` is skipped the same way. `active`
  comes from the snapshot, else `goal.status` `"running"`/`"paused"`, else
  it is inferred from whether any job or queued task exists.
- **Gaps are capped.** Each sample's state is weighted only until the next
  sample, never more than `MAX_GAP_MS` = 2 minutes, so a dead sampler does
  not fabricate filled time.

### The headline numbers

`summarize(samples, { from, to })` returns:

- `filledPct` — the share of active, non-limit-paused time **all** slots
  were filled (`filled >= max` for the whole span).
- `avgRunning` — the time-weighted mean of `running` over the same time:
  how many Devins were actually working, as opposed to `filledPct`, which
  credits ready and in-review slots too.
- `idleMinutes` — empty slot-minutes per cause.
- `activeMinutes`, `samples`, `target: 80`, `aim: 90`, and `success`
  (`filledPct >= 80` and `avgRunning >= 8`, `MIN_RUNNING = 8`).
- With no usable samples (or no measurable active time) every figure is
  `null` and `note: "not available"`. Never zeros.

### The idle causes

`CAUSES` is the fixed list: `planning`, `review`, `clash`, `empty`,
`ending`, `memory`, `limits`. `dominantCause` picks the one cause reported
per sample: an explicit `causes` field on the snapshot wins (a string, an
array — most frequent wins, ties break in `CAUSES` order — or a
`{cause: count}` object), otherwise `inferCauses` attributes each empty
slot in this order, each step capped by the slots still unexplained:

1. **`limits`** — the whole empty count when limit-paused; otherwise held
   jobs whose `heldReason`/`reason` matches
   `/limit|cap|copies|not available|reset/` claim one slot each.
2. **`clash`** — held jobs whose reason matches `/file|clash|overlap/`,
   plus queue entries flagged `clash` or `blocked === "clash"`.
3. **`memory`** — any held job whose reason matches neither pattern
   defaults to memory. Held/waiting jobs each claim at most one slot.
4. **`ending`** — when the snapshot sets `ending: true`, it claims all
   remaining empty slots: the goal is winding down.
5. **`review`** — the `inReview` count claims that many slots: finished
   jobs awaiting review hold their files but not a running agent.
6. **`planning`** — when the goal is active but nothing is running, ready,
   in review or held/waiting, all leftover empties are planning.
7. **`empty`** — whatever is left over; also the fallback when no cause
   explains anything.

Caveat (job 583 finding): `summarize()` gives **all** idle slots in a
sample to its single dominant cause, so `idleMinutes` is a coarse
attribution, not a per-slot split.

## Who writes `metric.jsonl`, and when

`sampleCopiesRunning()` in `constance-statusview.mjs` is the live writer:
each call appends one `slots.jsonl` record (the raw slot state, via
`constance-slotsampler.mjs`) **and** one `metric.jsonl` record —
`devinMetricAdd(store.dir, devinMetricSample({ goal, jobs, ready, max }))`
— scored by the same `sample()` rules above, from the real goal and job
list. The driver's `heartbeat()` calls it at most once per
`SAMPLE_GAP_MS` (60 s) while the driver runs, so a live instance writes
roughly one `metric.jsonl` line a minute, goal or no goal (beats with no
goal land as inactive samples). `addSample` caps the file at 20,000
lines; `readSamples` skips torn lines; `today(dir)` is `summarize()` over
local midnight to now.

## Where the number is shown

- **Overview (live).** `statusPayload()` calls `devinMetricToday(store.dir)`
  and passes `filledPct` to `constance-overview.mjs` as `metricToday`; the
  panel's instance overview prints it as "today's Devin metric X%" next to
  the shared pool line (`panel/constance/InstanceOverview.qml`). With no
  samples today it honestly shows "not available".
- **Productivity report (not yet).** `constance-productivity.build()` has
  `devinMetric`/`idleCauses` passthrough fields, and `compare()` leaves
  them out — but no real caller supplies them: `afterGoal()`'s
  `buildProductivity()` call passes only goal/jobs/duration/session
  numbers, so real productivity records carry `devinMetric: null`. The
  prodreport copies block likewise does not read `metric.jsonl`: its
  `avgRunning`/`idleMinutes` come from `ratio-samples.jsonl` via
  `constance-ratio-report.mjs`, and `idleByCause` is hardcoded `null`
  ("causes aren't sampled yet"). Wiring `summarize()`/`today()` output
  into `buildProductivity`'s `devinMetric`/`idleCauses` inputs is the
  remaining step.

## Tests

- `bin/constance-devinmetric.test.mjs` — `sample()` counting rules and
  cause attribution on hand-built snapshots, `addSample`/`readSamples`
  round-trip with torn lines skipped, `summarize()`/`today()`
  time-weighting, exclusions and the "not available" contract.
- `bin/constance-devinmetric.idle.test.mjs` — end-to-end idle-cause checks
  through `sample()` + `summarize()` for every cause.
- `bin/constance-devinmetric.paused.test.mjs` — limit-paused handling.
- `bin/constance-statusview.devinmetric.test.mjs` — the live wiring:
  `sampleCopiesRunning()` appends a `metric.jsonl` record per beat and
  `today()` then reports numbers.
- `bin/constance-fakepool-metric.test.mjs` and
  `bin/constance-prove.test.mjs` — simulated pools (fake jobs and finish
  times) scored through the real sampler and metric, asserting
  `filledPct >= 80`. These are simulations on fake data, not measurements
  of real Constance runs.
