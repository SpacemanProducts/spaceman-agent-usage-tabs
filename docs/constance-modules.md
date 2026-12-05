# constance.mjs module map

The goal of this goal: split `bin/constance.mjs` into focused modules. Every
module imports shared state and small helpers from `constance-ctx.mjs` — never
`constance.mjs` itself, which would be an import cycle (and would run `main()`).

## constance-ctx.mjs — the shared foundation (imported everywhere)

Holds the state every module needs: the job store (`store`), argv/stdout
helpers (`arg`, `out`, `fail`), `readData`/`freshData`/`readSettings`, the
brain and pacing helpers, the job-file helpers (`runDir`, `jobDoneFile`,
`tailFile`, `dropJobTmp`), and path constants (`SELF`, `STATE`, `ENV`).
`openStore()` itself is defined in `constance-jobs.mjs`; `constance-ctx.mjs`
calls it once for the shared `store`, and `constance.mjs` calls it directly
too (e.g. when a command names a different state dir). Imported by the other
six split modules and by `constance.mjs` itself.

## constance-statusview.mjs — status and board view

Token keeping (`keepTokens`, `tokensView`), the board payload
(`statusPayload`, `status`), the leverage/ratio samplers, the milk status,
`weekBoard`, `wallJson`. Three pieces `statusPayload()` needs stayed out of
this file: `sweep` and `copiesView` stayed in `constance.mjs`, while
`fillSlots` lives in `constance-handouts.mjs` (imported and re-bound by
`constance.mjs`). `constance.mjs` binds all three once with
`bindStatusDeps({ sweep, fillSlots, copiesView })` before any command runs.

## constance-stuckrun.mjs — stuck jobs and "Give it to Opus"

`checkStuck()` (called from the sweep) plus the takeover path: `takeOver()` and
the `takeoverCmd` CLI entry. The check logic lives in `constance-stuck.mjs` and
the Opus prompt/diff helpers in `constance-takeover.mjs`; this file is the
wiring. `sweep()` stayed in `constance.mjs` and is bound via
`bindStuckRunDeps({ sweep })`.

## constance-handouts.mjs — handing work to agents

The shared `handOut()` every delegate/queue/auto-retry goes through,
`launchJob()` that starts a reserved job, the ready-queue slot filling
(`fillSlots`, backlog refill bookkeeping), held-copy `releaseHeld()`,
`autoRetry()` for a copy that failed on its own, `claimCopy`/`copyRoom`, and the
`delegate()` command.

## constance-landing.mjs — landing finished jobs

The controller's commit (`commitForJob`), the self-merge path
(`maybeSelfMerge`/`spawnSelfMerge`/`runSelfMerge`), and the accept/send-back
merge and revert paths (`review`, `acceptMerge`, `reviewMerged`,
`batchReviewCmd`). `sweep()` and `autoNext()` stayed in `constance.mjs` and are
bound via `bindLandingDeps()`; calling one before the bind throws.

## constance-driverloop.mjs — the background driver

The `drive()` loop itself, its `heartbeat()`, the `nextStep` decision helpers,
step views, and what happens when a goal ends (`afterGoal`: history, goal
queue advance, owner notices, use-it-or-lose-it and morning report). The
sweep/slot helpers and the start/queue/notice functions it calls stayed in
`constance.mjs` and are bound via `bindDriverDeps()`.

## constance-commands.mjs — CLI dispatch

`dispatch(cmd, handlers)` holds the same command table `constance.mjs`'s
`main()` ran (`fullsuite` is intercepted in `constance.mjs` before dispatch).
Commands owned here (`status`, `queue`, `backlog`, `check`,
`report`, `job`, `split`, `spec`, `signals`, `log`, `summary`, `prodreport`,
`note`,
`lesson`, `needs-owner`, `route`, `reviews`, `scorecard`, `spare`, `pace`,
`agents`, `remote`) plus named helpers (`queueCmd`, `backlogCmd`, …). Commands
that are the driver's internals (`start`, `drive`, `watch`, `delegate`,
`wait`, `review`, `stop`, `takeover`, `goals`, `handoff`, `batchreview`,
`recover`, `jobs`, `selfmerge`) must be passed in via `handlers`, keyed by
command name; a missing handler fails with a clear message.

## Other constance-*.mjs modules

One line each, from each file's header comment. (The nine modules above plus
`constance-jobs.mjs`, which owns the job store `openStore()` lives in, are
not repeated here.)

- `constance-addinstance.mjs` — "add Constance B, then C" from the panel: picks the next missing instance, makes its state dir.
- `constance-affected.mjs` — maps the files a change touched to the `bin/*.test.mjs` files that can be affected, so only those run.
- `constance-agents.mjs` — which agents she may hand work to right now (installed, signed in, readable, under limits, free) and how to launch each headless.
- `constance-autoland.mjs` — decides whether a finished copy lands itself: the guard-clean/diff gate plus its own checks, replacing the old all-or-nothing self-merge.
- `constance-autolandrun.mjs` — the executor half of auto-landing: runs the steps `constance-autoland.mjs` planned for a copy job.
- `constance-autosplit.mjs` — turns a goal into ready-to-delegate jobs, one per checklist item naming its allowed files, padding with deeper-test jobs when too few.
- `constance-backlog.mjs` — the per-project backlog at `<project>/.constance/backlog.md`: owner-editable worthwhile work for leftover agent room.
- `constance-batchreview.mjs` — groups pending self-merged jobs into batches for review together instead of one diff at a time.
- `constance-board.mjs` — pure functions for the panel's job cards, "Now" line and goal history, over jobs.json / log.jsonl / history.jsonl With no goal running, the Now line says why the next queued goal did not start (needs the owner, queue paused, goal stopped, queue paused for a reason, waiting for approval); a rate-limited refused job shows plain "refused" on its card.
- `constance-brain.mjs` — which CLI runs Constance's own planning brain (default `claude`; `settings.constanceBrain` can point at another agent's CLI).
- `constance-brief.mjs` — a short cached repo brief (layout, test command, rules, never-touch files) so a worker's prompt carries just enough context.
- `constance-checklist.mjs` — parses a goal into its checklist items and tracks which are done.
- `constance-clihelp.mjs` — reads the per-project `.constance/cli-help.txt` dump and pulls out one agent's `--help` sections for delegate prompts.
- `constance-devinmetric.mjs` — how full her Devin copy slots stay while a goal runs, and why the empty ones sit idle.
- `constance-doctor.mjs` — `constance doctor`: a plain-words setup check per agent (installed, signed in, limits readable), each failure with the exact fix; pure, every probe injected.
- `constance-doctor-probes.mjs` — the real read-only probes behind `constance-doctor.mjs`: `which`, `<bin> --version` with a 5 s cap, and data.json record reads — never the network or a credential file.
- `constance-drivercrash.mjs` — the driver crash log (`driver-crashes.jsonl`): one line per crash, and three crashes inside ten minutes leave her stopped until the owner starts her again.
- `constance-firstreview.mjs` — a free worker's cheap read-only review of routine landed jobs before the Lead Chef; `riskOf()` flags diffs touching the plumbing itself.
- `constance-firstrun.mjs` — the first-run card: on a new machine she asks once — brain, per-agent plan, sandbox level — before the first real job; pure functions over injected settings/data.
- `constance-freewarn.mjs` — free-window warnings: catalog `freeWindows` entries ending within 24 h, naming which agent takes over.
- `constance-git.mjs` — `safeGit`: every host-side git call in a project or copy worktree after a worker ran there.
- `constance-goalclaim.mjs` — claims a goal's repo for the running instance so two Constances never work the same repository at once.
- `constance-goalqueue.mjs` — the owner's lined-up goal queue: starts the next goal when one ends well, pauses on problems that need the owner.
- `constance-guard.mjs` — post-run guardrails: a job's diff may touch only its allowed files; home/projects differences are only noted.
- `constance-handoff.mjs` — the per-project `.constance/handoff.md` carrying context between her brain's step sessions.
- `constance-instances.mjs` — the A/B/C instance split: separate state dirs sharing one plugin so each instance's history survives.
- `constance-jobctl.mjs` — board job control: is a worker waiting on a person, a safe output peek, a read-only diff, SIGSTOP/SIGCONT on its process group.
- `constance-joblog.mjs` — the per-job JSON-lines log (`job-log.jsonl`) with launch commands recorded safely: prompt text becomes a size marker, token-like values redacted; exports as jsonl or csv.
- `constance-keyring-login.mjs` — hands ONE agent's keyring secret to its sandbox as an env var or a 0600 file, read on the host only and wiped when the job ends.
- `constance-landsuite.mjs` — watchdog that runs the whole suite every N landings; on red it bisects to the culprit merge and plans a revert.
- `constance-lanes.mjs` — read-only sandboxed "lead" jobs, each working one real backlog item and handing back a `FIX: files :: what` report.
- `constance-leadpick.mjs` — the smart lead pick: which agent should run her planning brain and which of its models she leads with, from detected plans and the catalog.
- `constance-lessons.mjs` — the learning layer: lessons file in her state dir, per-project `.constance/rules.md`, guardrail text in every handoff.
- `constance-leverage.mjs` — the leverage meter: free-agent goal tokens per 1% of her own session window spent. The target is one number everywhere — 10M free-agent tokens per 1% of the Lead Chef's session — defined once as `TARGET_PER_PCT` in this module and shared by `constance-meters.mjs`, `constance-progress.mjs` and `constance-prodreport.mjs`. Each finished goal's tokens per 1% is recorded in outcomes and shown as a trend in the panel.
- `constance-levels.mjs` — sandbox levels (Strict, Extended, Host) per agent and per project from `constanceSandboxLevels`; pure functions, `now` and `home` injected.
- `constance-levels-cli.mjs` — the `C levels` CLI: the owner's one way to relax a worker's sandbox, reusing `constance-levels.mjs`'s own validation, never re-implementing it.
- `constance-logtext.mjs` — the log as plain text for the panel's "Copy all": every log.jsonl entry, oldest first, with headings.
- `constance-mergelock.mjs` — the merge lock: every merge into a project's branch runs one at a time across her separate processes.
- `constance-meters.mjs` — what the panel's moving parts read: the goal's stage bar and the Rev Meter, pure functions driven by real events.
- `constance-milk.mjs` — the "Lead Chef intensity" slider (`constanceMilk`, 0..100): how much work she keeps for herself versus hands to free agents.
- `constance-model.mjs` — her own model fallback: on a plan rejection of the picked model she drops Opus→Sonnet→Haiku and restarts the goal.
- `constance-modelprobe.mjs` — picks a model for a delegated job and proves it answers before trusting it; the agent CLI is injected as `run` so tests never touch a real login.
- `constance-morning.mjs` — the morning report: one short markdown recap when the goal queue runs empty.
- `constance-netretry.mjs` — network-failure handling for brain runs: a connectivity error retries with backoff instead of counting toward the failure limit, and `rebuildReport()` assembles the final report from the handoff so error text never becomes the report.
- `constance-notify.mjs` — her ears: read-only `busctl --user monitor` snoop of desktop notifications, matched to jobs by agent/done-file/folder.
- `constance-noworkers.mjs` — `noWorkersLine()`: "No free workers: the Lead Chef will do all the work and spend Claude tokens." when judged() finds no available worker; shown under the goal box, in the start reply and on the Now line.
- `constance-opus-bench.mjs` — measures how much of her own (Opus) context a goal costs, running the same fake goal against a given constance.mjs.
- `constance-outcomes.mjs` — the append-only outcomes log (`outcomes.jsonl`): one line per job that reached an end state, recorded before jobs.json drops finished jobs so scoreboard ranges keep counting them.
- `constance-overview.mjs` — the multi-instance dashboard row data: one row per Constance instance with goal, checklist progress and Devin pool share.
- `constance-pace.mjs` — her own pacing on the owner's plan: adaptive session/weekly budgets from the brain's own limits, not a fixed budget.
- `constance-failstreak.mjs` — repeated failures: 3 same-reason failed jobs in a row (free-model check, agy run check, guard) pause the agent (`fail-streaks.json`, pause kind `fail-streak`, 6 h); a clean job clears it; `failStreakLines()` for the Now line.
- `constance-pauses.mjs` — per-agent pauses (`agent-pauses.json`): one agent held off for a while, kept in her state dir so a restart doesn't forget it.
  Each pause keeps the wall's `kind`; `rateLimitLines()` gives one calm line per agent paused on a rate limit ("Kilo Code is rate limited, retrying later.").
- `constance-bgruns.mjs` — long background commands tracked in the handoff memory (`runs`: pid, exit file, log): `startRun`, `addRun`, `probeRun` (running / finished with exit code / gone), `runsMark` (part of the progress mark), `unreadOrAlive` (the driver never ends a goal while a run is alive or finished unread), `markRead`, `renderRuns` (the handoff's "Background runs" section). CLI: `handoff run start|add|read`.
- `constance-phone.mjs` — phone control: a tiny localhost HTTP server (reached via Tailscale Serve or SSH tunnel) for status, add-goal, pause/resume; phone goals wait for laptop approval.
- `constance-planroute.mjs` — plan-aware worker routing: which agent/model a delegated job runs on from the lead's plan, live pools and the catalog; advice only, never changes who gets the job.
- `constance-pluginwarn.mjs` — scans every instance's state dir for Constance goals pointing at the live plugin folder, so saved-before-the-fix goals still get caught.
- `constance-pool.mjs` — shared helpers for instances A/B/C; the pool file is now only a lock target (`withPoolLock` in constance-handouts.mjs).
- `constance-prodreport.mjs` — the "Copy productivity report" text: one plain-text page of a finished goal's numbers for pasting to Claude.
- `constance-productivity.mjs` — the per-goal productivity record (`productivity-<goalId>.json`): real numbers only, unknown ones null.
- `constance-progress.mjs` — the progress ping: one Now-row line on worker burn, leverage, running copies and session standing, throttled.
- `constance-projectdir.mjs` — resolves a real project folder for a worker launch; the sandbox needs a real dir to bind writable.
- `constance-queue.mjs` — the ready-task queue (`queue.json`): well-defined next tasks per project, auto-handed out when slots free.
- `constance-ramp.mjs` — how many copies of one agent may run and whether the machine has memory/spacing room to start one more.
- `constance-ratio-report.mjs` — after a goal, one honest look at free-copy tokens, Opus routing and slot idleness per point of session window spent.
- `constance-reasons.mjs` — the plain-words reason table behind `judge()`'s skip keys: every `reasonKey` maps to a `next` step in everyday words for the panel and the lead.
- `constance-refill.mjs` — backlog refill: when a project's ready queue runs low, turn open backlog items into tasks to queue (test, docs, task, bug only).
- `constance-refusal.mjs` — did a finished worker run actually refuse or just fail: `detectRefusal()` reads the log tail for a paywall, exhausted quota or rate limit and names the wall plus when it lifts.
- `constance-remote.mjs` — remote status, step one (read-only): a short plain-text summary of `status` safe to sync to a phone.
- `constance-report.mjs` — a finished goal's full report: `report-<goal id>.txt` in her state dir, fetched by the panel's "Show report".
- `constance-resetwake.mjs` — what to do the moment the lead's Session window resets, and how hard to push in the week's last 24 hours.
- `constance-resume.mjs` — her resume plan and "asked the owner" ledger: wait, resume or leave alone while a goal sits paused at a limit wall.
- `constance-retry.mjs` — the second-try rule: work sent back twice must be split smaller or done by Constance herself; `againOf` links a redo.
- `constance-route.mjs` — the model router: which Claude model each of her own steps runs on, cheap steps on the cheapest capable model.
- `constance-sandbox.mjs` — the bubblewrap sandbox every permission-off worker runs in: writable project, own config/login folders, fresh /tmp only.
- `constance-scoreboard.mjs` — per-agent (and per-agent+model) job outcomes over a range — this goal, today, this week — from jobs.json plus the outcomes log; practice jobs never count.
- `constance-scorecard.mjs` — the per-agent scorecard (`scorecard.json`): how reviewed jobs went per agent, feeding size hints and ranking.
- `constance-selfimprove.mjs` — the self-improvement loop: near goal's end a free Devin names the top 3 fixes from the productivity numbers.
- `constance-selfmerge.mjs` — self-merge: a copy whose own checks pass merges itself at once; her review happens later and can revert.
- `constance-slotsampler.mjs` — records the raw Devin-slot state once per sweep to slots.jsonl so the metric is scored after the fact.
- `constance-slots.mjs` — agent-side session slots: what still holds a live agent session or files, separate from copy slots.
- `constance-spare.mjs` — "use it or lose it": offers soon-resetting agents' leftover room to worthwhile backlog work, never burns it for nothing.
- `constance-specs.mjs` — job spec templates: prompt skeletons filled in rather than written freehand; `guessKind`/`fillSpec`.
- `constance-steps.mjs` — her brain in steps: what the driver does next and the prompt each step gets, replacing the one-long-session brain.
- `constance-stuck.mjs` — stuck detection for a running job: over twice its agent's usual time, or no file changes and no log output for IDLE_MS; powers the orange card and "Give it to Opus".
- `constance-strikes.mjs` — guardrail strikes expire: after EXPIRE_AFTER clean jobs in a row an agent's strikes drop to 0 and its task-size cap lifts again.
- `constance-summary.mjs` — "Copy summary": a plain-text board snapshot (goals, checklist, failed jobs, leverage, log tail) for pasting.
- `constance-tellowner.mjs` — the quiet desktop notice every Constance part uses.
- `constance-testkit.mjs` — shared setup for the end-to-end tests (`makeWorld`): fake claude/grok/devin/busctl, git repo, scratch home. Not a test itself.
- `constance-tiles.mjs` — the four glanceable top tiles (done, running, binding limit window, rate): pure wording over numbers the caller gathers; unreported shows "unknown" or "—".
- `constance-tidyup.mjs` — the "no idle ending" tidy-up phase: when real work is done she does not stop; leftover checklist work continues.
- `constance-tokens.mjs` — the token meter: per-worker tokens on its job, goal/today totals by agent, from folder-usage.json records.
- `constance-uninstall.mjs` — clean uninstall/reset for the plugin and Constance: `plan()` maps every state dir, worktree and per-project `.constance/` folder; `run()` previews removals, only `--yes` deletes.
- `constance-unreserve.mjs` — finds and clears stuck file reservations: dead-pid runs and holds with no running goal; finished jobs' reservations are never touched.
- `constance-wall.mjs` — Claude's own "you've hit your limit" exit: writes wall.json and pauses the driver until the reset time, never a failure.
- `constance-week.mjs` — weekly-aware pacing: never waste the lead's weekly limit and never run out of it.
- `constance-weekwire.mjs` — the one call driver and `status` share for "where does the week stand and how hard should she work now".
- `constance-worktree.mjs` — parallel copies: each editing job runs in its own git worktree on its own branch; accepted branches get merged.

## Wiring status

`constance.mjs` imports `constance-ctx.mjs` plus all six split modules
(`constance-statusview.mjs`, `constance-stuckrun.mjs`,
`constance-handouts.mjs`, `constance-landing.mjs`,
`constance-driverloop.mjs`, `constance-commands.mjs`) and binds all four deps
hooks at startup: `bindStatusDeps({ sweep, fillSlots, copiesView })`,
`bindStuckRunDeps({ sweep })`, `bindLandingDeps({ sweep, autoNext })` and
`bindDriverDeps({ sweep, releaseHeld, fillSlots, renderHandoffNow, resolveDir,
beginGoal, spawnWatcher, recordHistory, tellOwner, remoteFile })` — where
`fillSlots`/`releaseHeld` come from `constance-handouts.mjs`. The split is
fully wired; `constance.mjs` keeps only `sweep`, `copiesView`, `autoNext` and
the other functions the hooks bind.

## Shared helpers (not constance-*, added in 1.65.0)

- `brace-depth.mjs` — `braceDepth()`: open `{`/`[` depth of a JSON fragment, ignoring string contents; shared by `constance-refusal.mjs` and `kilo-free.mjs`.
- `devin-listing.mjs` — `parseDevinModels()`: `devin models` text/JSON to `[{id, name, family, note}]`, import-free (1.68.0; re-exported by `devin-model.mjs`).
- `free-models.mjs` — free models in an agent's live list (rows marked exactly "Free"), catalog free-window checks (`allWindowsEnded`, `windowEndedSince`) and `readLiveFree()` (1.68.0).
- `sqlite-columns.mjs` — `tableColumns()`: a SQLite table's column names as a Set (empty when the table is missing); shared by `kilo-usage.mjs` and `opencode-usage.mjs`.
