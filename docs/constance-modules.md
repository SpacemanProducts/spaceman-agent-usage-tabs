# constance.mjs module map

The goal of this goal: split `bin/constance.mjs` into focused modules. Every
module imports shared state and small helpers from `constance-ctx.mjs` — never
`constance.mjs` itself, which would be an import cycle (and would run `main()`).

## constance-ctx.mjs — the shared foundation (imported everywhere)

Holds the state every module needs: the job store (`store`), argv/stdout
helpers (`arg`, `out`, `fail`), `readData`/`freshData`/`readSettings`, the
brain and pacing helpers, the job-file helpers (`runDir`, `jobDoneFile`,
`tailFile`, `dropJobTmp`), and path constants (`SELF`, `STATE`, `ENV`). It is
the only place `openStore()` is called. Imported by all seven modules and by
`constance.mjs` itself.

## constance-statusview.mjs — status and board view

Token keeping (`keepTokens`, `tokensView`), the board payload
(`statusPayload`, `status`), the leverage/ratio samplers, the milk status,
`weekBoard`, `wallJson`. Three pieces stayed in `constance.mjs` (`sweep`,
`fillSlots`, `copiesView` inside `statusPayload`); `constance.mjs` binds them
once with `bindStatusDeps({ sweep, fillSlots, copiesView })` before any command
runs.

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
`main()` ran. Commands owned here (`status`, `queue`, `backlog`, `check`,
`report`, `job`, `split`, `spec`, `signals`, `log`, `summary`, `note`,
`lesson`, `needs-owner`, `route`, `reviews`, `scorecard`, `spare`, `pace`,
`agents`, `remote`) plus named helpers (`queueCmd`, `backlogCmd`, …). Commands
that are the driver's internals (`start`, `drive`, `watch`, `delegate`,
`wait`, `review`, `stop`, `takeover`, `goals`, `handoff`, `batchreview`,
`recover`, `jobs`, `selfmerge`) must be passed in via `handlers`, keyed by
command name; a missing handler fails with a clear message.

## Wiring status

`constance.mjs` currently imports only `constance-ctx.mjs`,
`constance-statusview.mjs` and `constance-stuckrun.mjs` (grep of its imports),
and binds the two deps hooks at startup. `constance-handouts.mjs`,
`constance-landing.mjs`, `constance-driverloop.mjs` and `constance-commands.mjs`
exist and are self-contained (they import ctx and the feature modules, never
`constance.mjs`), but `constance.mjs` does not import them yet — its local
copies of those functions still serve `main()` until the wiring lands.
