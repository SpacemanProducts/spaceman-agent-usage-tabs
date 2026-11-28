# constance.mjs module map

The goal of this goal: split `bin/constance.mjs` into focused modules. Every
module imports shared state and small helpers from `constance-ctx.mjs` — never
`constance.mjs` itself, which would be an import cycle (and would run `main()`).

## constance-ctx.mjs — the shared foundation (imported everywhere)

Holds the state every module needs: the job store (`store`), argv/stdout
helpers (`arg`, `out`, `fail`), `readData`/`freshData`/`readSettings`, the
brain and pacing helpers, the job-file helpers (`runDir`, `jobDoneFile`,
`tailFile`, `dropJobTmp`), and path constants (`SELF`, `STATE`, `ENV`). It is
the only place `openStore()` is called. Imported by the other six split
modules and by `constance.mjs` itself.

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
