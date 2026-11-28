# Parallel Constances (A, B, C)

Constance can run as three parallel instances — A, B and C — sharing one
plugin install. Each instance keeps its own state directory, so every
instance's history survives independently, and the pieces that keep them
from colliding (one job counter, per-instance branch/worktree names, repo
claims, a shared Devin session count) exist as `bin/` modules. Some are
already wired into the production path; "What is not wired yet" at the
bottom lists exactly which functions still have no production caller.

## State dirs

`bin/constance-instances.mjs` gives each instance its own state dir via
`stateDir(id, base)` (`constance-instances.mjs:39`): A keeps the existing
base dir (`~/.local/state/omarchy/agent-usage-tabs/constance`, or under
`$XDG_STATE_HOME`); B and C use sibling dirs `constance-b` and
`constance-c`. A shared dir `constance-shared` (`sharedDir`,
`constance-instances.mjs:44`) holds what all instances must agree on: the
job counter and the repo claims. `INSTANCES` is `A`, `B`, `C`
(`constance-instances.mjs:26`); anything else is rejected by `checkId`.

**Wired:** `CONSTANCE_INSTANCE=A|B|C` is read in `bin/constance-ctx.mjs:31`
and selects the state dir at `constance-ctx.mjs:32`, so a second Constance
really can run on `constance-b`/`constance-c` today by setting that env
var. Unset — or any other value — keeps the base dir exactly.
`constance-statusview.mjs:285-286` maps the same three ids to dirs for the
multi-instance overview rows.

## Job ids, branches and worktrees

Job numbers for B and C come from ONE counter in
`constance-shared/job-counter` (`nextJobId`,
`constance-instances.mjs:96`), taken under an exclusive O_EXCL lock file;
a lock whose pid is dead — or ownerless for 30 s — is taken over
(`constance-instances.mjs:67`). The counter is seeded once from every
instance's `jobs.json` plus each store's `next` counter
(`maxJobId`, `constance-instances.mjs:49`), so numbers never repeat even
when two instances start jobs at once.

Branches and worktrees are named per instance (`branchFor`,
`worktreeFor`, `constance-instances.mjs:108,115`): A keeps
`constance/job-N` and worktree `job-N` exactly as before; B and C use
`constance-b/job-N` / `constance-c/job-N` and worktree subfolders
`b/job-N` / `c/job-N` under the same worktree root, so paths can never
collide. For A — or an unset/unknown `CONSTANCE_INSTANCE` — production
keeps its own `constance-worktree.mjs` `branchFor`/`worktreeFor`.

**Wired:** `bin/constance-handouts.mjs:43-48` picks the mode once:
`instId` is `B` or `C` only when `CONSTANCE_INSTANCE` is exactly that
(valid `A` falls through to the legacy path, so A's ids come from its own
store's `s.next++`). `mintJobId` calls `nextJobId` with the shared dir and
every instance's state dir for seeding; `wtFor`/`brFor` return the
instance-prefixed paths. `handOut` uses all three at
`constance-handouts.mjs:334,339`, records the result on the job
(`j.worktree`, `j.branch`), and `createJobWorktree` then creates the
worktree at those recorded paths (`constance-handouts.mjs:54-72`).

## One Constance per repo

`claimRepo()` claims a whole git repository for one instance. The repo's
identity is its common git dir (`repoKey`,
`constance-instances.mjs:123`), resolved via `git rev-parse
--git-common-dir` — a linked worktree resolves to the same dir as the main
checkout, so one claim covers the repo everywhere. Claims live as files in
`constance-shared/repos/` named by a sha1 of that path; a second LIVE
instance gets an error ("already claimed by Constance X"), a dead holder's
claim is taken over.

**Wired:** `launchJob` claims the repo for a project-folder job (one with
no worktree of its own) when a sibling state dir exists —
`constance-handouts.mjs:433-454` calls `claimRepo` under the same pool
lock, and a live sibling's claim refuses the launch. Copy jobs are
untouched: their worktree is already theirs alone. `afterGoal` releases
the claim when the goal ends (`releaseRepo`,
`constance-driverloop.mjs:415-421`), only while a sibling dir exists —
a lone instance never creates the shared dir.

## Sharing Devin's 10 sessions

Two layers exist; only one is wired.

**Wired — counting across instances.** `copySlotsEverywhere()`
(`constance-handouts.mjs:237`) counts this instance's copy jobs via
`copySlots` (`constance-ctx.mjs:194`: same agent, same repo dir, a copy
number, and a live session per `holdsSession` or parked `held`) plus each
sibling instance's `jobs.json` read read-only — a missing dir is skipped,
never created (`siblingStateDirs`, `constance-handouts.mjs:232`). It feeds
the free-slot counts in `fillSlots` (`constance-handouts.mjs:136-140,145-147`) and
`claimCopy` (`constance-handouts.mjs:265`), so the per-agent limit —
Devin's published cap of 10 (`PUBLISHED_MAX`), lowered by
`constanceMaxCopies` — is enforced
against the TOTAL across A, B and C, not per instance. Because every
instance counts every sibling's jobs before launching, two instances can't
both take the last slot: when at least one sibling state dir exists on
disk (`poolLockNeeded`, `constance-handouts.mjs:253`) a copy job's whole
count-and-launch decision in `handOut` runs under the shared pool lock
file (`withPoolLock`, `constance-handouts.mjs:259,369`). With no siblings
— or for a non-copy job — it runs exactly as before, unlocked.

`nextInstance` and `planningAllowed` from `constance-pool.mjs` ARE wired —
through the planning gate described under "Stop order near the Claude
limit" below (`poolPlanGate`, `constance-driverloop.mjs:189-201`).

**Partially wired — the pool module.** `bin/constance-pool.mjs` is the
fuller design: one `devin-pool.json` in the shared dir, mutated under
`constance-mergelock`'s `withLock` so separate processes can't
interleave. `acquire()` (`constance-pool.mjs:69`) never waits — a full
pool answers "pool full" at once; slots are owned by pid and dead holders
are pruned. `memoryOk()` (`constance-pool.mjs:134`) is the pool-wide
memory/start-spacing gate (same free-memory floor as the ramp,
`lastStartAt` shared across all instances). Production imports the module
in two places: `constance-handouts.mjs:15` takes the `POOL_FILE` name as
the lock-file basename in `withPoolLock`, and
`constance-driverloop.mjs:21` imports `planningAllowed`, `nextInstance`
and `PLANNING_STOP` for the planning gate below.
`acquire`, `release` and `memoryOk` still have no production callers —
only tests exercise them (`constance-pool.test.mjs`,
`constance-pool.memory.test.mjs`, `constance-instancepool.test.mjs`,
`constance-prove.test.mjs`). So the 10-session cap
holds via the jobs.json counting above, but there is no shared slot
registry and no pool-wide memory gate yet.

## Stop order near the Claude limit

Claude's limits are shared by all instances, so `PLANNING_STOP`
(`constance-pool.mjs:28`) staggers who keeps planning as the Session meter
climbs: B stops at 75%, C at 80%, A keeps its existing 90% pace rule. "No
reading means allowed" — an unknown meter can't prove a wall.

**Wired — the planning gate.** `poolPlanGate`
(`constance-driverloop.mjs:189-201`) runs inside `decideStep` whenever
`nextStep` returns a `plan` action (`constance-driverloop.mjs:231`,
`decideStep` itself at :204, called from the drive loop at
`constance-driverloop.mjs:633,641`), so it engages
on every planning decision. It engages only when a sibling has a live
goal: `poolCopies` (`constance-driverloop.mjs:164-186`) reads each other
instance's `jobs.json` and sets `shared` only when a sibling's goal is
`running` or `paused` (`constance-driverloop.mjs:174-175`); with no live
sibling goal the step passes through untouched. When shared, the gate can
turn the plan into a `wait` in two ways: `planningAllowed` (called at
`constance-driverloop.mjs:194`, defined `constance-pool.mjs:122`) pauses
planning at this instance's `PLANNING_STOP` threshold, and `nextInstance`
(called at `constance-driverloop.mjs:198`, defined
`constance-pool.mjs:109`) yields the plan step when the pool says another
instance should take the next free Devin slot.

## Session slots vs file claims

`bin/constance-slots.mjs` splits what holds capacity into two kinds.
**Sessions** (`runningSessions` :29, `freeSlots` :36): only live sessions
count — `waiting`/`running`/`starting`/`held-starting` jobs; a `finished`
job frees its session the moment it lands even while its files stay
claimed through review; `held` jobs reserve files but not a session.
**Files** (`lockedFiles` :49): claimed through `waiting`, `held`,
`running`, `finished` and in-hand jobs until accept/reject.
`holdsSession` (:24) is the shared predicate used by `copySlots` and
`copySlotsEverywhere`. `itemsInProgress` (:68) counts open jobs per
checklist item; `READY_MAX` = 15 (:77) caps the ready queue inside
`shouldPlan`; `shouldPlan` (:86) decides when planning refills free slots.

**Partially wired:** `holdsSession` is used in production
(`constance-ctx.mjs:18`, `constance-handouts.mjs:17`) and `shouldPlan` is
called from `constance-steps.mjs:77` (fed by `decideStep`,
`constance-driverloop.mjs:216-230`). `runningSessions` (:29) is wired too:
`poolCopies` counts each instance's live Devin sessions with it
(`constance-driverloop.mjs:22,168,183`). `freeSlots`, `lockedFiles` and
`itemsInProgress` have no production
callers — `constance-driverloop.mjs`'s `decideStep` computes its own
slot/ready counts from `copySlots`/`readyTasks`
(`constance-driverloop.mjs:218-221`) instead, and `READY_MAX` only acts
through `shouldPlan`.

## Tidy-up phase and lending slots

`bin/constance-tidyup.mjs` is the pure logic for the "no idle ending"
phase. `phase()` (:69) returns `work`, `tidy` or `done` from open
checklist items, jobs and queued tasks; `isTidyItem` (:45) is
keyword-based. `release()` (:85) says how many copy slots she can lend
the other instances: none during real work, all but the ones her tidy
jobs occupy in `tidy`, everything when `done`. `canStartNextGoal()` (:96)
allows the folder's next queued goal only once tidy-up needs no more file
edits.

**Partially wired:** `constance-driverloop.mjs:28` imports `phase` (as
`tidyPhase`), `isTidyItem` and `canStartNextGoal`; `afterGoal` uses them at
`constance-driverloop.mjs:360-372` to queue a "Tidy-up left over:"
follow-up goal when every open checklist item is tidy work, and
`canStartNextGoal` gates the next queued goal for the same folder at
`constance-driverloop.mjs:465-473` (it waits while an open job still
holds files). `release()` still has no production caller — nothing lends
slots to other instances yet.

## Queue scanning and wait notes

`bin/constance-queue.mjs` serves the ready-task queue; the
multi-instance bits are `scanTasks()` (:132) and `waitNotes()` (:178).
`scanTasks()` walks a project's pending tasks oldest-first and splits them
into `ready` and `tasks` (every scanned task). A task waits when any of
its files is busy or already claimed by an earlier pick, or — when the
caller passes per-agent free slots — when its named agent has none; an
agent-less task goes to any free copy agent in order. Blocked tasks never
stall the ones behind them; each carries a `waitReason`. `waitNotes()`
filters a scan's waiting reasons to the ones that are new or changed
since the last sweep, so each reason is logged once, not every sweep.

**Wired:** `fillSlots` calls `scanTasks` with the full slot arguments —
`agents` (per-agent free slots from `copySlotsEverywhere`) and
`copyAgents` — at `constance-handouts.mjs:149`, and `waitNotes` at
`constance-handouts.mjs:150`. `readyTasks()`/`pendingTasks()`/`queueView()`
callers (`constance-driverloop.mjs:180,221,362`,
`constance-statusview.mjs:213,301`, `constance-handouts.mjs:145,186,213`)
still scan without slot args.

## Overview rows

`bin/constance-overview.mjs` builds the multi-instance dashboard row
data: one row per instance (A, B, C) showing its goal, checklist
progress, current item, folder and how many of the shared pool's Devin
slots it holds, plus `totalRunning`, `poolMax` and a today-metric
percent. `read()` (:92) builds it from each instance's `jobs.json`; a
missing or broken file yields an idle row, never a throw.

**Wired:** `constance-statusview.mjs:16` imports `read` as
`overviewRead` and calls it at `constance-statusview.mjs:289` for every
instance state dir that exists on disk, adding the result as `overview`
in the status view (`constance-statusview.mjs:300`). The panel renders it:
`panel/constance/InstanceOverview.qml` draws one line per instance plus
the shared Devin pool, bound in `Panel.qml:3099-3105`, and an
`InstanceSwitcher` (`Panel.qml:3083-3098`) picks which instance's goal,
jobs and log the panel shows when more than one state dir exists.

## What is not wired yet

- `constance-pool.mjs`: `POOL_FILE` is used as the `withPoolLock`
  basename (`constance-handouts.mjs:15`) and `planningAllowed` (:122),
  `nextInstance` (:109) and `PLANNING_STOP` (:28) are wired through the
  planning gate (`poolPlanGate`, `constance-driverloop.mjs:189-201`,
  called from `decideStep` at :231 — it only engages when a sibling
  instance has a live goal). `acquire` (:69), `release` (:91) and
  `memoryOk` (:134) are exercised only by tests.
- `constance-instances.mjs`: `nextJobId`, `branchFor`, `worktreeFor`,
  `INSTANCES`, `stateDir`, `sharedDir`, `repoKey`, `claimRepo` and
  `releaseRepo` are all wired (`constance-handouts.mjs:14,43-48,433-454`,
  `constance-driverloop.mjs:20,415-421`, `constance-ctx.mjs:17,31,32`,
  `constance-statusview.mjs:19,285-286`).
- `constance-slots.mjs`: `runningSessions` (:29) is wired through
  `poolCopies` (`constance-driverloop.mjs:168,183`); `holdsSession` and
  `shouldPlan` are wired as above. `freeSlots` (:36), `lockedFiles` (:49)
  and `itemsInProgress` (:68) have no production callers;
  `decideStep` computes its own counts instead.
- `constance-tidyup.mjs`: `release` (:85) has no production caller —
  nothing lends slots to other instances yet. `phase`, `isTidyItem` and
  `canStartNextGoal` are wired.
- There is no multi-instance launcher beyond the `CONSTANCE_INSTANCE`
  env var, and no per-instance settings; the pool's shared
  `devin-pool.json`/`memoryOk`/`acquire`/`release` design is
  unused (only `planningAllowed`/`nextInstance`/`PLANNING_STOP` are wired,
  via the plan gate).
