# Leverage 1.62: Lead Chef tokens per 1% of Session

The metric: free-worker tokens burned per 1 percentage point of the Lead Chef's
(Claude Opus) own Session window spent. `TARGET_PER_PCT` in
`bin/constance-leverage.mjs` is **10M** today (raised from 5M in job 414); the
task brief and `docs/constance-history.md` still say 5M — both are quoted below.

## Numbers I can prove

| Goal | When | Free tokens | Session spent | Tokens per 1% | Source |
|---|---|---|---|---|---|
| 4d893c99 (broad test sweep, 167 jobs) | 2026-11-25→26, ~16 h | 447.5M | 122% | **3.67M** | `/var/tmp/constance-plan/st.json` (`leverage`) + `measure.log` |
| 25caa765 (queue/brain-backends goal) | snapshot mid-goal, ~2 h in | 25.6M | 58% | **442K** (not final) | `/var/tmp/constance-tools/st.json` (`leverage`) |
| f2f4b2b7 (the 1.59 goal) | finished | 709.3M | 554% | **1.28M** | `docs/leverage-1.60.md` (from `history.jsonl` kind `ratio`) |
| 7e8a83b0 (the 1.60 goal) | snapshot at review step 34, mid-goal | 101.1M | 105% | **963K** (not final) | `docs/leverage-1.60.md` |

Checks on the arithmetic: 447,504,440 / 122 = 3,668,069 — exactly the
`perPct` in the status payload. The token total is the sum of `job.tokens`
over the goal's jobs (164 of 167 jobs reported; I re-summed the st.json jobs
and got the same 447,504,440). `sessionSpent()` in `bin/constance-leverage.mjs`
sums every rise of the Session `used` fraction across `leverage.jsonl` samples
taken since `goal.startedAt`, counting a reset as a fresh rise from 0.

Goal 4d893c99's `measure.log` (a 30-minute `C status` sampler an earlier job
left in `/var/tmp/constance-plan/`) shows the ratio is a cumulative average,
not a marginal rate: it swung 0.22M → 7.03M → 3.67M per 1% during the goal as
Session spend outpaced new delegation late in the run. Only the goal-end
figure (3.67M) is comparable to the ratio reports.

## How it was measured

- `bin/constance-statusview.mjs` `statusPayload()` → `leverageView()` →
  `leverage({ tokens, spentPct })`; samples are appended by
  `addSample(leverage.jsonl, { at, used })` on every status read (the panel
  polls every ~3 s, so the Session % series is dense).
- The two `st.json` files are verbatim `node bin/constance.mjs status`
  output saved by that sampler; fields used: `goal.id`, `goal.startedAt`,
  `goal.finishedAt`, `leverage.{tokens,spentPct,perPct}`, `jobs[].tokens`,
  `jobs[].status`.
- `docs/leverage-1.60.md` numbers come from `bin/constance-ratio-report.mjs`
  `ratioReport()`/`saveReport()` writing `{kind:"ratio"}` rows to the state
  dir's `history.jsonl` at goal end.

## This goal (1d12332c), read by the lead on the host

Read with `C status --brief` (field `leverage`) at review step 53, 2026-12-01, after
the last jobs merged: **382,301,741 free-worker tokens / 103% Session spent =
3.71M per 1%** (target 5M in the brief, 10M in `TARGET_PER_PCT`). Same
`statusPayload()` -> `leverageView()` path as above; the jobs could not read it
from their sandbox, the lead can. Below the 5M target, about the same as goal
4d893c99 (3.67M), so the `status --brief` cut has not yet been measured over a whole goal.

## What could not be measured, and why

- **This goal (the one job 1493 belongs to).** Its state — `jobs.json`
  (which holds `goal.handoff.steps` with per-step `promptChars`),
  `history.jsonl`, `leverage.jsonl` — lives in
  `~/.local/state/omarchy/agent-usage-tabs/constance*/` on the host. This job
  runs inside bubblewrap: `/home/dev` is a tmpfs carrying only
  `.config/devin`, `.local/{bin,share/mise}`, `.cache/devin` and git config —
  there is no `.local/state` at all (verified: `ls ~/.local/state` → absent).
  The goal is also still running, so there is no end-of-goal ratio row yet.
- **Session % before/after each step.** The pace marks are the same
  `leverage.jsonl` samples plus `goal.handoff.steps[].startedAt/endedAt` in
  `jobs.json` — both unreachable from this sandbox. No surviving `/var/tmp`
  copy of that goal's state exists.
- **How often she actually runs `C status`/`C jobs` mid-step.** Her Claude
  Code transcripts (`~/.claude`) are not mounted either; the frequency claim
  below rests on the ROLE/handoff text steering her to those commands, not on
  a transcript count.

## The single largest cost in the lead's prompts

**`C status` and `C jobs` dump the entire Constance state into her context.**

- `statusPayload()` (`bin/constance-statusview.mjs:386-436`) returns `jobs`
  with every field except `prompt`/`guardBefore` — `task`, full `summary`,
  `files`, `worktree`, `branch`, `log` path per job — plus `board`, `agents`,
  `pace`, `queue`, `signals`, `overview`, and `log: store.readLog(150)`.
  `jobsCmd()` (`bin/constance.mjs:758-762`) does nearly the same minus
  board/agents/log-tail.
- Measured on the real 167-job goal snapshot: **725,813 bytes ≈ ~180K tokens
  per call** (chars/4, the bench's own convention). Every later turn of that
  step's session re-reads it — input tokens are per-turn context sums
  (`docs/opus-per-goal.md`), so one `C status` late in a step costs its size
  once per remaining turn, and prompt caching only discounts the re-reads.
- The ROLE text (`bin/constance-driverloop.mjs:617`) tells her "`C status`
  shows the goal split into numbered items" and to check `practice: true`
  there; the handoff template points at `C status`/`C jobs` for full goal
  text and open-job lists — so on a big goal she has real reasons to call it,
  and each call is a small novel.

**Concrete cut:** give the brain a slim variant — e.g. `C status --brief` /
`C jobs --brief` emitting per job only `{id, agent, worker, status, title,
items, finishedAt}` plus the checklist state, and dropping `log`, `signals`,
`overview`, `agents` detail and per-job `task`/`summary`/`worktree` (all
already in `handoff.md` or one `C job ID` away). Keep the fat payload for the
panel's 3 s poll — `status()` is shared, so the slim form must be a separate
code path, not a change to `statusPayload()` itself. On a 167-job goal that
is ~725 KB → roughly ~30 KB per call.

Runner-up, for the record: each review step injects up to 10 job packets
(`reviewPacket()` in `bin/constance-driverloop.mjs:81-91` → `clipPacket()`/
`stepPrompt()` in `bin/constance-steps.mjs:152-184`; `task` alone may run
`PACKET_MAX` = 6000 chars per job) — worst case ~30K tokens in the first
message, re-read every turn. And every step is a fresh session whose startup
the code itself prices at "~70K tokens" (`constance-steps.mjs:87`), paid once
per step per turn-zero.

## `C status --brief` (job 1534)

Implemented the cut above as `statusBrief()` in
`bin/constance-statusview.mjs`, reached via `node bin/constance.mjs status
--brief` (intercepted in `bin/constance.mjs` next to `doctor`/`joblog`, since
the command table lives in `constance-commands.mjs`). It runs the same
`statusPayload()` — same sweep and side effects — then prints only `{goal
(handoff memory dropped), checklist, practice, jobs, closed}`: in-flight jobs
(waiting/running/held) as `{id, agent, item, title, status}`, every ended
status as a count. Logs, signals, agents, pace, tokens, board, queue and
overview stay panel-only.

Measured on the test fixture (`bin/constance-status.brief.test.mjs`: a running
goal, 150 finished jobs with ~400-char task+summary each, 3 in-flight jobs):
**313,719 → 3,617 bytes** (~87× smaller; a second run measured 314,606 →
3,469). Repointing the lead's prompts at `--brief` is a separate job — the
`C status` suggestions live in `constance-driverloop.mjs`/`constance-handoff.mjs`.
