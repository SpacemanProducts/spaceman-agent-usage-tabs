# Principal review — branch constance-next, release 1.59.0

Scope: `bin/constance-sandbox.mjs`, `bin/constance-levels.mjs`,
`bin/constance-jobs.mjs`, `bin/constance-mergelock.mjs`,
`bin/constance-landing.mjs`, plus the modules they call into
(`constance-selfmerge.mjs`, `constance-autolandrun.mjs`,
`constance-firstreview.mjs`, `constance-worktree.mjs`,
`constance-git.mjs`, `constance-handouts.mjs`, `constance.mjs` sweep).
Every finding below was verified by reading the code; the only runtime check
run was the project's own test files for these modules (all pass). Anything I
could not fully verify is marked **[unverified]**.

The goal spec `.constance/goal-spec-1.59.md` named in the task was not present
in this worktree, so this review is against the code and CLAUDE.md notes only.

## Findings (ranked)

### 1. HIGH — `riskOf()`'s denylist misses the modules that control the sandbox itself, so a hostile diff can be auto-accepted by a free worker

`bin/constance-firstreview.mjs:16-22` flags a merged job as "risky" only when a
changed path or the diff text matches one of five regexes
(sandbox/guard/limits/credentials/merge). Several security-critical modules
contain **none** of those trigger strings — verified by grep: whole-file match
count is 0 for `constance-levels.mjs`, `constance-levels-cli.mjs`,
`constance-backlog.mjs`, `constance-firstrun.mjs`, `constance-ramp.mjs`, and
only incidental counts for `constance-jobs.mjs`, `constance-handouts.mjs`,
`constance-agents.mjs`, `constance-worktree.mjs`, `constance-ctx.mjs` (a small
hunk can easily produce a trigger-free diff).

Consequence: a job whose allowed files include `bin/constance-levels.mjs` —
the module that decides whether a worker runs with **no sandbox at all**
(`host` level) — self-merges, gets a read-only "first review" from a free
agent, and on a `VERDICT: PASS` first line is auto-accepted with no Lead Chef
review (`bin/constance-landing.mjs:525-542`). Same for `constance-jobs.mjs`
(the job store and the `overlaps()`/`conflicts()` file-exclusion logic),
`constance-handouts.mjs` (the launch path), `constance-agents.mjs`
(`accountEnv`/`judge`).

What breaks: the design promise "risky plumbing always goes to the lead" is
enforced by a denylist that does not name the plumbing. Over-flagging is safe;
under-flagging here is not.

Fix: replace the regex denylist with an allowlist of plainly-safe paths (or add
explicit filename patterns for `constance-levels*`, `constance-jobs`,
`constance-handouts`, `constance-agents`, `constance-worktree`,
`constance-ctx`, `constance-projectdir`, `constance-queue*`, `constance.mjs`
itself), and add a test asserting each is flagged.

### 2. MEDIUM — the jobs-store lock can be broken as "stale" and the old owner's cleanup then deletes the *new* owner's lock

`bin/constance-jobs.mjs:31-40`: `update()` takes `jobs.lock` as a bare
directory. A lock older than 10 s is `rmdir`'d with no ownership check, and
the holder's `finally` does `fs.rmdirSync(lock)` unconditionally. If an
`update()` critical section ever runs past 10 s (stopped process, stalled
disk, a slow `fn`), a second process breaks the lock, acquires it, releases
it — and the first process's `finally` can then remove a *third* process's
fresh lock, letting two `update()` calls interleave and lose writes in
`jobs.json`. `constance-mergelock.mjs` solves exactly this with an `owner`
file and an ownership-checked release (`mergelock.mjs:34-42,177`); the job
store never got the same treatment.

What breaks: silent lost updates to job statuses under exactly the
contention the lock exists for.

Fix: write `owner` (pid) inside the lock dir like mergelock does, and in the
`finally` only `rmdir` when the recorded owner is this process.

### 3. MEDIUM — `commitForJob` silently drops a job's edits to any path that was already dirty before the run

`bin/constance-landing.mjs:62-64`: the commit path list is
`dirtyPaths(dir)` minus `j.guardBefore.dirty`. A path dirty before the run is
excluded *even when the job also edited it* — the pre-run and post-run states
of that one file can't be separated, so the exclusion is defensible, but when
every covered path lands in `before` the function returns at line 64 with **no
log at all**. The job is `finished`, the guard is clean (the path is in its
allowed list), and review sees no commit and no note — the work sits
uncommitted in the tree, indistinguishable from the owner's own edits.

What breaks: honest data — a finished job whose change never landed anywhere
reviewable, with no signal why.

Fix: when covered dirty paths exist but are all excluded by `before`, log a
`note` saying the job's edits to pre-dirty paths were left uncommitted.

### 4. MEDIUM — `describe({level:"strict"})` claims every promise is kept while the strict sandbox has full network egress

`bin/constance-sandbox.mjs:169-182` (`sandboxArgs`) never passes
`--unshare-net`, so every strict worker has the network. Yet
`bin/constance-levels.mjs:190` returns `{ exposes: [], brokenPromises: [] }`
for strict, and the CLI prints "every promise kept"
(`constance-levels-cli.mjs:130`). Meanwhile `describe()` for an *extended*
entry with `network: true` lists "no push" and "no spend" as broken
(`constance-levels.mjs:181-182`) — for the same egress strict always has.
Either strict's promises are enforced by something else (they are not — a
worker can `curl` project files anywhere its own login allows), or the
extended description over-warns. Today the panel/CLI tells the owner strict
keeps promises it cannot keep.

What breaks: honest-data rule — the level description misstates the sandbox.

Fix: pick one truth — either add `--unshare-net` (plus explicit per-agent
 allowances) for strict, or list the network-broken promises for strict too.

### 5. MEDIUM — a send-back of a merged job can revert the wrong commit when `mergeCommit` is missing

`bin/constance-landing.mjs:446`: `const target = j.mergeCommit || j.commit`.
`j.commit` is the controller commit on the job's *branch* (set by
`commitForJob`, `constance-landing.mjs:79`), not the merge commit. If
`mergeCommit` is ever empty on a `merged` job (**[unverified]** how often —
`m.commit` is `rev-parse HEAD` after merge and could be "" on git failure),
`revertMerge` (`constance-selfmerge.mjs:216-239`) sees a 1-parent commit,
reverts it normally, and reports success — undoing only the branch tip's
diff while the rest of the job's work stays merged, presented to the owner
as "its self-merge was reverted".

What breaks: a send-back that silently does a partial revert.

Fix: refuse the send-back when `mergeCommit` is empty ("nothing recorded to
revert") instead of falling back to `j.commit`.

### 6. LOW — `conflicts()` ignores jobs in `conflict` status even though they keep their worktree and branch

`bin/constance-jobs.mjs:64-66`: overlapping files are only claimed by jobs in
`held/running/waiting/finished`. A `conflict` job keeps its worktree and
branch for the owner (`constance-landing.mjs:307-310`), but its file list is
immediately reusable — a new job can be delegated onto the same files while
the conflicted work is still unresolved, producing a second conflict or
entangled edits in the shared checkout.

What breaks: file-exclusion guarantee has a hole exactly while a conflict is
being resolved by hand.

Fix: include `"conflict"` in the status list in `conflicts()` (or document
that conflicted files are deliberately freed).

### 7. LOW — merge-lock staleness trusts pid liveness, so a recycled pid can hold the lock for up to an hour

`bin/constance-mergelock.mjs:30-33,45-51`: a lock is stale only when the
recorded pid is dead. Pids are recycled; an unrelated long-lived process
holding the dead owner's pid keeps `merge.lock` "held". Self-merges wait
`waitMs: 60*60*1000` (`constance-landing.mjs:280`) before failing, and
`acceptMerge` retries for ~100 s then errors
(`constance-landing.mjs:419-431`). Fail-safe (no wrong merge), but a
self-merge can sit blocked for an hour on a phantom holder.

Fix: also record start time/boot id in `owner` and treat a pid whose
start-time doesn't match as stale.

### 8. LOW — auto-land's moved-branch path merges in a second lock hold without re-rebasing onto the newer HEAD

`bin/constance-autolandrun.mjs:173-195`: when the in-lock rebase moves the
branch, the affected tests re-run *outside* the lock, then the merge happens
in a second `withMergeLock`. Between the two holds another merge can land, so
the final merge combines the branch with upstream commits the branch's tests
never saw (the non-auto-land `selfMerge()` does rebase+retest+merge in one
hold, `constance-selfmerge.mjs:118-153`). Semantic conflicts between the two
landings are possible; git-level conflicts are still caught.

What breaks: a small test-coverage gap in the auto-land path vs. the
whole-suite path.

Fix: inside the second lock hold, re-run `rebase` and, if it moved again,
retest once more (bounded) before merging.

### 9. LOW — `NODE_OPTIONS`/`NODE_PATH` cross into the sandbox verbatim

`bin/constance-sandbox.mjs:295`: both are in `ENV_KEEP`. `NODE_OPTIONS` can
carry `--require`/`--import` and `NODE_PATH` adds module search dirs; either
can redirect code loading for every `node` the worker spawns. The values come
from Constance's own environment (owner-controlled), so this is not
worker-reachable today — but a single exported `NODE_OPTIONS=--require
<path>` in the owner's shell silently runs that file inside every sandboxed
job. The `SECRETISH` filter does not cover them because they are allowlisted
by name.

Fix: drop `NODE_OPTIONS`/`NODE_PATH` from `ENV_KEEP` (or strip
`--require`/`--import`/`--loader` values in `sandboxEnv`).

### 10. LOW — job `finishedAt` is taken from the done file's mtime, which the worker controls

`bin/constance.mjs:122`: `j.finishedAt = fs.statSync(f).mtimeMs`. The done
file lives in the job's own writable tmp; a worker can `touch -d` it to any
time, skewing `reviewQueue` ordering (`constance-jobs.mjs:114-116`), history
timestamps and any "time to finish" metric derived from `finishedAt`.
Content is already worker-controlled, so impact is cosmetic — but it is a
place where a worker writes a timestamp the controller trusts.

Fix: use `Date.now()` at sweep time for `finishedAt` (keep mtime only for the
torn-write staleness check at line 126-127, where it is already used
correctly).

## Test gaps noticed

- No test asserts `riskOf()` flags the security modules in finding 1 —
  `constance-firstreview.test.mjs` covers the parser/router, not the denylist
  contents.
- No test covers the jobs.lock stale-takeover ownership race (finding 2);
  `constance-mergelock.*.test.mjs` covers the merge lock only.
- `constance-levels-cli.mjs` (`buildEntry`/`writeSettings` lock) has no
  dedicated test file.

## What looks solid (checked, no finding)

- `protectedBinds`/`gitPointer` fail closed on missing git dirs and bind all
  git data + `.constance/` read-only, including the worktree `commondir`
  case (`constance-sandbox.mjs:92-152`).
- `extraRw`/`extraRead` refuse home, `/`, project overlap and protected git
  paths (`constance-sandbox.mjs:194-211`); `resolveLevel` fails closed to
  strict on any validation error and copies are pinned strict
  (`constance-handouts.mjs:536-541`).
- `safeGit` pins `GIT_DIR`/`GIT_WORK_TREE`, strips `GIT_CONFIG_*`/`GIT_DIR`
  env, and disables fsmonitor/hooksPath (`constance-git.mjs:17-47`).
- `withLock`'s staged-rename publish + guard mutex + owner-checked release
  is careful and well-tested (`constance-mergelock.mjs`).
- The suite sandbox (`suiteArgs`) adds `--unshare-net`, `--new-session` and an
  empty env — strictly tighter than the worker box, as documented.
- Self-merge re-checks job status inside the merge lock before merging
  (`constance-landing.mjs:221-225,272-276`), and `revertMerge` refuses
  non-self-merge merge commits (`constance-selfmerge.mjs:228-233`).
