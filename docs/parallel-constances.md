# Parallel Constances (A, B, C)

Constance can eventually run as three parallel instances — A, B and C —
sharing one plugin install with separate histories, never colliding on
branches, worktrees or repos. The pieces exist as `bin/` modules with their
own tests, and some are already wired into the production path; "What is not
wired yet" at the bottom lists exactly which functions still have no
production caller.

## State dirs

`bin/constance-instances.mjs` gives each instance its own state directory so
every instance's history survives independently. A keeps the existing dir
(`~/.local/state/omarchy/agent-usage-tabs/constance`, or under
`$XDG_STATE_HOME`); B and C use sibling dirs `constance-b` and `constance-c`.
A shared dir `constance-shared` holds what all instances must agree on.

**Wired:** `CONSTANCE_INSTANCE=A|B|C` is read in `bin/constance-ctx.mjs:31`
and selects the state dir via `instStateDir` (`constance-ctx.mjs:33`), so a
second Constance really can run on `constance-b`/`constance-c` today. Any
other value — or unset — keeps the base dir exactly.

## Shared job counter, branches and worktrees

Job numbers come from ONE counter in `constance-shared/job-counter`, taken
under an exclusive lock file (stale locks from dead pids are taken over). The
counter is seeded once from every instance's `jobs.json`, so branches never
collide even when two instances start jobs at once: A keeps `constance/job-N`
and worktree `job-N`; B and C use `constance-b/job-N` / `constance-c/job-N`
and worktree subfolders `b/job-N` / `c/job-N`.

**Not wired:** `nextJobId`, the instance-aware `branchFor`/`worktreeFor`,
`repoKey`, `claimRepo` and `releaseRepo` in `constance-instances.mjs` have no
production callers — only their tests call them. Production job creation
still uses `constance-worktree.mjs`'s own `branchFor`/`worktreeFor`
(`constance/job-N`, `job-N/`), imported at `constance-handouts.mjs:23` and
called at `constance-handouts.mjs:320,329`. `sharedDir` *is* used in
production (`constance-handouts.mjs:14`, for the pool lock path below).

## One Constance per repo

`claimRepo()` claims a whole git repository for one instance. The repo's
identity is its common git dir (a linked worktree resolves to the same dir as
the main checkout), so the claim covers the repo everywhere. Claims live as
files in `constance-shared/repos/`; a second live instance gets an error, a
dead holder's claim is taken over, and `releaseRepo()` frees it on stop.

**Not wired:** `claimRepo`/`releaseRepo` (`constance-instances.mjs:139,171`)
have no production callers, so nothing stops two instances from working the
same repo today.

## The shared Devin session pool

`bin/constance-pool.mjs` caps total Devin sessions across all instances at 10
by default (lowered by `constanceMaxCopies`). The state is one
`devin-pool.json` in the shared dir, mutated under `constance-mergelock`'s
lock so separate processes can't interleave. Slots are owned by pid: a dead
holder's slot is pruned automatically, a live one never goes stale. `acquire()`
never waits — a full pool answers "pool full" immediately. Each start also
passes a pool-wide memory gate (`memoryOk`): the same free-memory floor as the
ramp (max(2 GiB, 10% of total)), with start spacing counted across ALL
instances via the pool's shared `lastStartAt`.

**Partially wired:** the only production import of `constance-pool.mjs` is
the `POOL_FILE` name (`constance-handouts.mjs:15`), used as the lock-file
basename in `withPoolLock` (`constance-handouts.mjs:240-243`). `acquire`,
`release`, `nextInstance`, `planningAllowed`, `memoryOk` and `MAX_COPIES`
have no production callers — only `constance-pool.test.mjs` exercises them.

What *is* live is a narrower version of the same idea, in
`constance-handouts.mjs` itself: `copySlotsEverywhere()`
(`constance-handouts.mjs:218`) counts this instance's copy jobs via
`copySlots` plus each sibling instance's `jobs.json` read read-only (a
missing dir is skipped, never created), matching the same rule — same agent,
same repo dir, a copy number, and a live session or parked `held`. It feeds
`claimCopy` (`constance-handouts.mjs:247`) and the per-agent free-slot count
in `fillSlots` (`constance-handouts.mjs:118,127,307`). And whenever at least
one sibling state dir exists on disk (`poolLockNeeded`,
`constance-handouts.mjs:234`), the whole count-and-launch decision runs under
the pool lock file (`constance-handouts.mjs:350`) so two instances can't both
take the last slot. With no siblings it runs exactly as before, unlocked.

Who gets a free slot in the pool design: `nextInstance()` picks among
instances with ready work — fewest running sessions first, ties go to A,
then B, then C. **Not wired:** nothing calls it.

## Stop order near the Claude limit

Claude's limits are shared by all instances, so `PLANNING_STOP` in
`constance-pool.mjs` staggers who keeps planning as the Session meter climbs:
B stops at 75%, C at 80%, and A keeps its existing pace rules (the 90% pause).
"Planning" means delegating new edits; sessions already running keep landing.
No reading means allowed — an unknown meter can't prove a wall.

**Not wired:** `planningAllowed()` (`constance-pool.mjs:122`) has no
production caller, so no instance currently stops planning early on a shared
Claude meter.

## Session slots vs file claims

`bin/constance-slots.mjs` splits what holds capacity into two kinds, per agent.
**Sessions** (`runningSessions`, `freeSlots`): only live sessions count —
`running`, `waiting`, `starting`/`held-starting` jobs. A `finished` job frees
its session the moment it lands, even while its files stay claimed until
review; `held` jobs reserve files but not a session. **Files**
(`lockedFiles`): files stay claimed through `waiting`, `held`, `running`,
`finished` and in-hand jobs, until the job is accepted or rejected — queued
work never touches files another job still owns.

`itemsInProgress()` counts open jobs per checklist item so new tasks spread
across items. `shouldPlan()` plans while there is a free session slot, fewer
than 15 ready tasks, an open item, and no planning step already running —
jobs may be in flight; planning refills free slots instead of waiting for
everything to land.

**Partially wired:** `holdsSession` is used in production
(`constance-ctx.mjs:18`, `constance-handouts.mjs:17`) and `shouldPlan` is
called from `constance-steps.mjs:68` (reached via `constance-driverloop.mjs`).
`runningSessions`, `freeSlots`, `lockedFiles`, `itemsInProgress` and
`READY_MAX` have no production callers — `driverloop`'s `decideStep`
computes its own slot/ready counts from `copySlots`/`readyTasks`
(`constance-driverloop.mjs:146-152`) instead.

## Tidy-up phase and lending slots

`bin/constance-tidyup.mjs` is the pure logic for the "no idle ending" phase
(keyword-based, no I/O). `phase()` returns `work`, `tidy` or `done` from open
checklist items, jobs and queued tasks (tidy = final tests, suite run,
version bump, changelog, README/docs, report, tidy-up; an item with a work
verb like fix/add/implement is never tidy). `release()` says how many copy
slots she can lend the other agents: none during real work, all but the ones
her tidy jobs occupy in `tidy`, everything when `done`. `canStartNextGoal()`
allows the folder's next queued goal only once tidy-up needs no more file
edits — read-only report jobs never block.

**Partially wired:** `constance-driverloop.mjs:25` imports `phase` (as
`tidyPhase`) and `isTidyItem`; `afterGoal` uses them at
`constance-driverloop.mjs:195-198` to queue a "Tidy-up left over:" follow-up
goal when every open checklist item is tidy work. `release()` and
`canStartNextGoal()` have no production callers — nothing lends slots to
other instances and nothing gates the next goal on tidy-up state yet.

## Queue scanning and wait notes

`bin/constance-queue.mjs` serves the ready-task queue; the multi-instance
bits are `scanTasks()` and `waitNotes()`. `scanTasks()` walks a project's
pending tasks oldest-first and splits them into `ready` and `tasks` (every
scanned task). A task waits when any of its files is busy or already claimed
by an earlier pick, or — when the caller passes per-agent free slots — when
its named agent has none; an agent-less task goes to any free copy agent in
order. Blocked tasks never stall the ones behind them; each carries a
`waitReason`. `waitNotes()` filters a scan's waiting reasons to the ones that
are new or changed since the last sweep, so each reason is logged once, not
every sweep.

**Wired:** `fillSlots` calls `scanTasks` with the full slot arguments —
`agents` (per-agent free slots from `copySlotsEverywhere`) and `copyAgents`
— at `constance-handouts.mjs:130`, and `waitNotes` at
`constance-handouts.mjs:131`. `readyTasks()`/`pendingTasks()` callers
(`constance-driverloop.mjs:151,197`, `constance-statusview.mjs:213`,
`constance-handouts.mjs:126,167`) still scan without slot args.

## Overview rows

`bin/constance-overview.mjs` builds the multi-instance dashboard row data: one
row per instance (A, B, C) showing its goal, checklist progress, current item,
folder and how many of the shared pool's Devin slots it holds, plus
`totalRunning`, `poolMax` and a today-metric percent. `read()` builds it from
each instance's `jobs.json`; a missing or broken file yields an idle row,
never a throw.

**Partially wired:** `constance-statusview.mjs:16` imports `read` as
`overviewRead` and calls it at `constance-statusview.mjs:286` for every
instance state dir that exists on disk, adding the result as `overview` in
the status view (`constance-statusview.mjs:297`). No QML file references
`overview`, so the rows are computed but not displayed.

## What is not wired yet

- `constance-pool.mjs`: only `POOL_FILE` has a production importer
  (`constance-handouts.mjs:15`). `acquire` (:69), `release` (:91),
  `nextInstance` (:109), `planningAllowed` (:122) and `memoryOk` (:134) are
  exercised only by tests.
- `constance-instances.mjs`: only `INSTANCES`, `stateDir` and `sharedDir` are
  used in production (`constance-ctx.mjs:17,31,33`,
  `constance-handouts.mjs:14,241`, `constance-statusview.mjs:19,282`).
  `nextJobId` (:92), instance-aware `branchFor`/`worktreeFor` (:104,111),
  `repoKey` (:119), `claimRepo` (:139) and `releaseRepo` (:171) have no
  production callers.
- `constance-slots.mjs`: `runningSessions` (:29), `freeSlots` (:36),
  `lockedFiles` (:49), `itemsInProgress` (:68) and `READY_MAX` (:77) have no
  production callers; only `holdsSession` and `shouldPlan` are wired.
- `constance-tidyup.mjs`: `release` (:85) and `canStartNextGoal` (:96) have
  no production callers; only `phase` and `isTidyItem` are wired.
- There is no multi-instance launcher beyond the `CONSTANCE_INSTANCE` env
  var, no per-instance settings, and the panel does not render overview
  rows (they are computed in `constance-statusview.mjs` but no QML reads
  them).
