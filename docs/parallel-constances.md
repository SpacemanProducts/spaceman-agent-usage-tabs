# Parallel Constances (A, B, C)

Constance can eventually run as three parallel instances — A, B and C —
sharing one plugin install with separate histories, never colliding on
branches, worktrees or repos. The pieces exist as `bin/` modules with their
own tests. **None are wired into `constance.mjs` yet** — today a single
Constance runs, exactly as before.

## State dirs

`bin/constance-instances.mjs` gives each instance its own state directory so
every instance's history survives independently. A keeps the existing dir
(`~/.local/state/omarchy/agent-usage-tabs/constance`, or under
`$XDG_STATE_HOME`); B and C use sibling dirs `constance-b` and `constance-c`.
A shared dir `constance-shared` holds what all instances must agree on.

## Shared job counter, branches and worktrees

Job numbers come from ONE counter in `constance-shared/job-counter`, taken
under an exclusive lock file (stale locks from dead pids are taken over). The
counter is seeded once from every instance's `jobs.json`, so branches never
collide even when two instances start jobs at once: A keeps `constance/job-N`
and worktree `job-N`; B and C use `constance-b/job-N` / `constance-c/job-N`
and worktree subfolders `b/job-N` / `c/job-N`.

## One Constance per repo

`claimRepo()` claims a whole git repository for one instance. The repo's
identity is its common git dir (a linked worktree resolves to the same dir as
the main checkout), so the claim covers the repo everywhere. Claims live as
files in `constance-shared/repos/`; a second live instance gets an error, a
dead holder's claim is taken over, and `releaseRepo()` frees it on stop.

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

Who gets a free slot: `nextInstance()` picks among instances with ready work —
fewest running sessions first, ties go to A, then B, then C.

## Stop order near the Claude limit

Claude's limits are shared by all instances, so `PLANNING_STOP` in
`constance-pool.mjs` staggers who keeps planning as the Session meter climbs:
B stops at 75%, C at 80%, and A keeps its existing pace rules (the 90% pause).
"Planning" means delegating new edits; sessions already running keep landing.
No reading means allowed — an unknown meter can't prove a wall.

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

## Queue scanning and wait notes

`bin/constance-queue.mjs` already serves the single instance; the
multi-instance bits are `scanTasks()` and `waitNotes()`. `scanTasks()` walks a
project's pending tasks oldest-first and splits them into `ready` and `tasks`
(every scanned task). A task waits when any of its files is busy or already
claimed by an earlier pick, or — when the caller passes per-agent free slots —
when its named agent has none; an agent-less task goes to any free copy agent
in order. Blocked tasks never stall the ones behind them; each carries a
`waitReason`. `waitNotes()` filters a scan's waiting reasons to the ones that
are new or changed since the last sweep, so each reason is logged once, not
every sweep.

## Overview rows

`bin/constance-overview.mjs` builds the multi-instance dashboard row data: one
row per instance (A, B, C) showing its goal, checklist progress, current item,
folder and how many of the shared pool's Devin slots it holds, plus
`totalRunning`, `poolMax` and a today-metric percent. `read()` builds it from
each instance's `jobs.json`; a missing or broken file yields an idle row,
never a throw.

## What is not wired yet

- `constance.mjs` does not import `constance-instances`, `constance-pool`,
  `constance-slots`, `constance-overview` or `constance-tidyup`. The single
  driver still uses `constance-worktree.mjs`'s own `branchFor`/`worktreeFor`
  (plain `constance/job-N`, `job-N/`) and `constance-ramp.mjs`'s per-instance
  memory check.
- There is no multi-instance launcher, no per-instance settings, and the
  panel does not render overview rows.
- `constance-tidyup.mjs` documents itself as "the pure logic the driver will
  wire in later", and `scanTasks()`'s `agents`/`copyAgents` slot arguments
  are optional and off by default; callers use `readyTasks()` without them.
