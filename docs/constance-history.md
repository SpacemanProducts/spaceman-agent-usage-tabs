# Constance history

Moved verbatim from CLAUDE.md "Decisions already made" (job 1432). Hard rules stay summarized in CLAUDE.md; this file keeps the dated changelog of what each version added.

- **Constance** (C button, `bin/constance*.mjs`, 2026-11-23): runs as the real `claude` CLI (Opus,
  skip-permissions) on the paid plan, never via a reused OAuth token. Workers come only from
  `judge()` in `bin/constance-agents.mjs` (installed, signed in, readable, every limit < 85%, free;
  Claude is never a worker; Devin pinned to free `swe-2-flash-medium` until the collector's
  free date). Pacing is `bin/constance-pace.mjs` (delegate when burn > 1 or >= 70%, pause at 90%).
  She only runs on a goal the owner gives; the goal-less background loop is a later version.
  `bin/constance.test.mjs` runs the whole loop with fake `claude`/`grok`.
  Since 1.40.0 she has a learning layer (`bin/constance-lessons.mjs`: seeded
  `lessons.json` in her state dir, `C lesson`, per-project `.constance/rules.md`)
  and post-run guardrails (`bin/constance-guard.mjs`: allowed-files diff check,
  home/projects snapshot, strikes cap task size). Since 1.41.1 the guard never deletes,
  moves, checks out or cleans anything: it reverts only a commit verified as the run's own
  (new since the pre-run HEAD) and reports the rest; paths dirty before the run are never blamed.
  She refuses to start in the home folder itself.
  Lessons and project rules are advice appended to prompts — never edit ROLE's
  core rules for them.
  Since 1.41.0 she also hears finish signals (`bin/constance-notify.mjs` +
  `watch` command: read-only `busctl --user monitor` snoop of
  org.freedesktop.Notifications, matched to jobs by agent/done-file/folder,
  foreign agents logged and left alone; since 1.41.1 only Ghostty/agent-CLI senders are heard,
  bodies are never stored, foreign runs keep no text, and the watcher exits when the goal ends) and has a real ready-task queue
  (`bin/constance-queue.mjs`, `C queue`, auto-handed on review accept, shown in
  the panel's job board as queued cards).
  Since 1.42.0 every worker runs in bubblewrap (`bin/constance-sandbox.mjs`, test
  `constance-sandbox.test.mjs`): writable = project, the agent's own config/login folders
  (`PROFILES`), a per-job /tmp. The home folder is an empty tmpfs with only the toolchains
  bound back read-only. There is no bus, ssh-agent or display (Qt is pinned to `QT_QPA_PLATFORM=offscreen`, there and in the self-merge suite, so `qml6` runs headless instead of aborting), and all git data (`.git`, or a worktree's
  pointer and the shared git dir) plus `.constance/` are read-only (see 1.50.2 below). `judge()` refuses any agent that can't be sandboxed, and
  without bwrap none launch. Keyring-login agents (copilot, cursor, antigravity) need the
  owner's opt-in via `constanceKeyringAgents` in settings.json, because the filtered bus
  proxy (`--talk=org.freedesktop.secrets`) exposes the whole keyring. Cursor only looks
  in the keyring when DISPLAY is set, so its profile sets a dead `:99`.
  Checked live 2026-11-24: all six sign in sandboxed. Devin, Copilot and Antigravity
  finished a tiny job; Grok wrote it, then hit its free limit; Codex and Cursor were at
  their free limits. Devin and Copilot ran rm/mv on outside canaries and got EROFS.
  Antigravity refused to run the command.
  Practice mode (`constancePractice` setting, panel switch, OFF by default since 1.59.0): `delegate` only
  logs the agent, reason and full prompt (kind `practice`) and the job is born finished — nothing
  launches, nothing changes. Model fallback (`bin/constance-model.mjs`): a plan rejection of the
  model ("issue with the selected model … may not have access") drops her opus→sonnet→haiku, logs
  kind `model`, and restarts the goal on a fresh session (a rejected run leaves no session, so
  `--resume` can't be used); other errors never downgrade her.
  Since 1.44.0 Devin runs up to 10 copies (its published concurrent limit — since 1.60.0 the
  configured ceiling is 20, not confirmed by Devin; `constanceMaxCopies` lowers it) and they ramp
  (`bin/constance-ramp.mjs`): one start per 30 s, only under
  0.8 load per core and >= max(2 GiB, 10%) free memory. Otherwise the job is `held` (files and
  copy number reserved) and `releaseHeld()` starts it from wait/jobs/the driver heartbeat.
  Tests use a fake `CONSTANCE_PROC` and `CONSTANCE_RAMP_GAP_MS=0`.
  Since 1.45.0 practice shows a copy's real prompt (its worktree for pwd and the done file),
  stored as `practiceWorktree`/`practiceBranch`, never `worktree`/`branch` (those drive merge and
  cleanup). The panel log is selectable with Copy / Copy all (`constance.mjs log`).
  Since 1.46.1 `review` refuses anything but a finished job (it sweeps first, so a just-landed
  done file counts), and `stop` runs the guard on every job that was running before its
  worktree/tmp is dropped, so a halted agent's stray changes are still checked and logged.
  The guard diff-checks every commit since the pre-run HEAD, reported or not (work another job
  running in the same folder was allowed to do is excused); home/Projects changes are `guard-notice`
  log lines, never strikes. Her own jobs' finish signals come from the done file, the process exit
  and the log tail (`recordSignal`, one per job). The model fallback matches only Claude Code's
  exact "issue with the selected model … may not exist / may not have access to it" message.
  Since 1.47.0 the panel's TOKENS section (`bin/constance-tokens.mjs`) shows each running worker's
  tokens and goal/today totals from `folder-usage.json` records (now with a session `start`). A job
  matches a session by folder + start inside its run: all sessions in a copy's own worktree; exactly
  one, with no overlapping same-agent job, in a shared folder. Anything else is "can't tell". Counts
  are kept on the job (`tokens`) before worktrees are dropped. `status` starts a background rescan
  at most every 30 s while a worker runs (`CONSTANCE_TOKENS_GAP_MS` shortens it in tests).
  Since 1.48.0 her panel is a board (`status` -> `board`): Now line, goal checklist
  (`bin/constance-checklist.mjs`: items = the goal's top-level numbered/bulleted lines, else the whole
  goal; a job counts for an item only via `delegate --item N`, or when the goal has one item; ticked only
  by `check N` after the whole item is checked, never by a merged job, since one job is often just a part), job cards and history
  (`bin/constance-board.mjs`; `history.jsonl`, older goals rebuilt from log.jsonl, tokens only where
  known), and the log folded with job/worker/kind filters. `job ID` gives a card's full prompt/report.
  Goal queue (`bin/constance-goalqueue.mjs`, `goal-queue.json`, `C goals ...`): the driver's `afterGoal()`
  records history, then either starts the next goal in the same driver or, when `needsOwner()` finds a
  problem, pauses the queue, logs `needs-you` and sends a silent notify-send. Stop never advances the
  queue; a goal started by hand or "Start next" clears a pause.
  Since 1.49.1 (the 2026-11-24 failure: Keep going pressed at Session 100%, she resumed into the wall
  three times): a window at 100% is a hard stop Keep going can't override; Keep going matches a reset
  time within 5 min (resets_at jitters); a paused goal resumes only on a current reading (limits present,
  not `unsure`); Claude's "hit your … limit · resets <time> (<zone>)" exit writes `wall.json`
  (`bin/constance-wall.mjs`) and pauses until that time, never counting as a failure.
  Since 1.49.0: a per-agent scorecard (`bin/constance-scorecard.mjs`, `scorecard.json`, recorded once per
  reviewed job) ranks `agents` and gives size hints (advice, not enforced); the second-try rule
  (`bin/constance-retry.mjs`) makes `delegate` refuse work sent back twice unless it is a strict-subset split
  (`--again ID` links a redo). Use it or lose it (`bin/constance-spare.mjs` + `bin/constance-backlog.mjs`,
  `<project>/.constance/backlog.md`): only in `afterGoal()` when the queue is empty, one backlog-only goal per
  reset window (`spare.json`), Claude takes only review/bug/design; setting `constanceUseItOrLoseIt` (default on).
  There is still no goal-less loop, so spare room is only checked when a goal ends. Morning report
  (`bin/constance-morning.mjs`) when the queue empties after a queued or backlog goal. Copy jobs (own worktree)
  are never excused by, and never excuse, other jobs' files. Lessons are tidied once (`tidied: 1` marker).
  Since 1.50.0: copies start as soon as memory allows (no load check, no
  30 s spacing; `bin/constance-ramp.mjs`), and the ready queue fills every free slot after each sweep
  (`readyTasks` in `bin/constance-queue.mjs`, `fillSlots`), not only on accept. A clean copy (guard clean,
  diff inside its list; since 1.50.2 the report is never a signal) self-merges after the project's real suite passes
  (`bin/constance-selfmerge.mjs`, one rebase-and-retry on conflict, else status `conflict`); her review comes
  later (`reviews.json`, `C reviews`): accept confirms, send-back runs `git revert`. `constanceSelfMerge:
  false` turns it off. Leverage meter (`bin/constance-leverage.mjs`, `leverage.jsonl`): free-agent goal
  tokens per 1% of her Session spent (target 5M per 1%, 1,000M per session), in status, the panel tiles
  and history; the best handoff kind becomes a lesson. Milk Opus slider (`bin/constance-milk.mjs`,
  `constanceMilk` 0..100, default 25) sets review depth, task size and planning in her prompt; sandbox and
  guardrails never change. A clean exit with items or jobs still open resumes her with a nudge (max 3 per
  goal). **Panel closing bug:** the shell's inotify watcher reloads every plugin (closing panels) on any
  write inside `~/.config/omarchy/plugins/` except top-level hidden entries and `.git`, so `.constance/`
  done files and `handoff/HANDOFF.md` in this folder closed it. Project-folder jobs now write done files
  in their sandbox tmp, and `bin/handoff.mjs` never writes inside the plugins folder. Remote control is
  only a proposal (`docs/remote-control.md`) plus a read-only `remote-status.txt` (`C remote`); no port,
  nothing sent.
  Since 1.50.1: the merge lock (`bin/constance-mergelock.mjs`) is pid-owned, never stale while its holder
  lives, and only its owner removes it; a self-merge runs the suite outside it, then under it rebases onto
  the current branch (suite again if that moved it) and merges `--no-ff` (one merge commit, so a send-back
  revert undoes every commit). A job's `merged` status and its cleared `selfMerging` flag land in one
  store update, and `wait` never hands out a job still flagged (the cause of the flaky sm1/sm2 check).
  The sweep's "finished" update also sets `settling` (`settling`/`inHand` in `bin/constance-jobs.mjs`, ignored
  after 60 s), cleared once the guard and the self-merge decision are done; `wait` skips such jobs and
  `review` refuses them, so she is never handed a job a self-merge is about to take.
  Since 1.51.0: the second wiring pass connects the helpers in `bin/constance.mjs` — after each sweep
  `refillQueue` turns open backlog items into ready tasks when the queue is under 3 and copy slots are
  free (`refills.json` marks the take with the job id only when it starts); a copy that failed on its own
  gets one auto-retry on a fresh copy with the error tail before review (`again`-linked, never twice, a
  refused handoff falls back to normal review); `C batchreview [--apply FILE]` reviews up to five
  self-merged jobs in one pass; `afterGoal` saves the ratio report to `history.jsonl` (`kind:"ratio"`,
  filtered out of goal records) with 1–3 lesson lines; `C split`/`C spec`/`C route` autosplit a goal,
  fill a spec template and name a step's model; the heartbeat sends the progress ping and follows
  `resumePlan` for wall-paused goals. Deep tests hardened the helpers: the guard lets an allowed dir cover
  its files, checks renames both sides (`--name-status`, `-z` porcelain, `--untracked-files=all`) and
  reports rewritten history instead of passing clean; the sandbox refuses dangerous `extraRw` and always
  ro-binds `.git/config`; the merge lock's takeover is atomic and sync-only; selfmerge's reviews
  read-modify-write is locked and a half-merge (staged, no MERGE_HEAD) cleans the index/tree; wall keeps
  the stated reset when the "resets" line precedes the hit line; ramp fails closed on malformed
  machine/ramp (no NaN admits); tokens, scorecard, queue (locked writes), pace, backlog, agents
  (`judge()` treats malformed input as unavailable, never a crash), notify (never stores a body) and
  spare/goalqueue all take bad input without crashing or leaking.
  Since 1.52.0: the goal queue stops only for `queueStops()` stops (Stop, `C needs-owner`, a merge conflict);
  failed goals, unreviewed jobs and open items are logged notes and the next goal starts (`failReason`/`endNotes`
  in history). `C summary` (Copy summary chip) is `bin/constance-summary.mjs`, max 80 lines. Her brain is
  `constanceBrain` (claude | antigravity, `bin/constance-brain.mjs`, docs/brain-backends.md): agy only with
  "antigravity" in constanceKeyringAgents, pacing from its model's pool bars renamed Session/Weekly, no resume
  (fresh prompt each start), a quota line is a wall ("Antigravity said it hit its limit"), and it is never a
  worker while it is her brain.
  Since 1.56.0 (constance-handoff) there is no long brain session: each planning step and each review batch is a fresh session
  (`bin/constance-steps.mjs`: `nextStep()` plans, reviews, waits with no brain running, or ends; a step that moved
  nothing is a nudge, max 3) that reads only `<project>/.constance/handoff.md` (`bin/constance-handoff.mjs`,
  rendered from `goal.handoff` in jobs.json, under 150 lines, controller-written only, read-only to workers)
  plus lessons and the batch's job reports, then exits. Never reintroduce `--resume` across steps. Opus per
  goal is measured with `bin/constance-opus-bench.mjs` (results in `docs/opus-per-goal.md`).
  Since 1.56.0 no worker launches without a real project folder (`bin/constance-projectdir.mjs`, checked in
  `launchJob` and in `sandboxArgs`: missing/blank/relative/non-folder, `/`, home or above are refused).
  Since 1.56.1 every ready-queue task carries the goal it was queued in (`goal`); only that goal hands it out,
  shows or counts it. Pending tasks of other goals are expired (`expireTasks`) and their refills.json entries
  dropped, so nothing queued in one goal leaks into the next (wrong item numbers, unplanned review steps).
  Since 1.57.0 an idle panel folds a finished goal into one "Last goal" line (`constance-last-goal.js`) with the
  goal box first; Show report unfolds it with the full report from `C report` (`report-<id>.txt`, not the clipped
  4000 chars). The order swap is one Item placing Brain/Milk and the goal box (`constanceSetup`), no copies.

  Since 1.50.2 (security review, 2026-11-25): workers can't write ANY git data or `.constance/`
  (read-only binds; `protectedPaths` in `bin/constance-sandbox.mjs`) and are told not to commit;
  `commitForJob` in `bin/constance.mjs` commits the job's own changed, listed files on the host after
  the guard. Every host git call on a job folder uses `safeGit` (`bin/constance-git.mjs`). The guard
  attributes no commit to a job except the one Constance vouches for, so it never reverts others' work.
  Self-merge needs `testCommands()` (rules.md `test:`/`build:`, committed package.json, or bin/*.test.mjs)
  run via `suiteLaunch` (no net, no /run, empty env); an agent's "tests pass" is never a signal.
  `mergeBranch` refuses a checkout with tracked uncommitted changes. Accept locks first (`acceptMerge`,
  `CONSTANCE_ACCEPT_WAIT_MS`). A dirty worktree at self-merge -> status `failed` (frees the slot).
  Copy starts are spaced (`RAMP.minGapMs` 5 s, `CONSTANCE_RAMP_GAP_MS`), memory read per start.

  Since 1.55.0 (constance-next, -qt, -panel landed on the security fixes, 2026-11-26): on every conflict
  the 1.50.2 rule won and the feature was re-applied on top. The shared-job guard deferral and the
  copy-merge excuse from 1.54.0 are gone (the guard never blames commits it didn't vouch for, and
  `mergeBranch` won't merge into a dirty checkout); `mergeBranch` never resets/cleans on a failed merge
  (it flags it). Qt's offscreen pin for the suite lives in `suiteEnv`. A worktree pointer naming a
  missing git dir refuses to launch. The repo brief, batch-review diff, autosplit, stuck check and
  takeover use `safeGit`. A failed self-merge suite leaves the copy `finished` for review; only a dirty
  or unreadable worktree makes it `failed`. Smoke-tested 2026-11-26 with a real Devin copy job: Devin
  works with read-only git data (git status reads fine, every write gets EROFS) and Constance commits
  its files on the host.
  Since 1.52.0 (owner request): "Give it to Opus" (`C takeover ID`, `bin/constance-takeover.mjs`) is the
  ONE way Claude works as a worker; `judge()` still never lists Claude. It stops the worker, keeps its
  changes and log, and relaunches the same job (same id, files, guard snapshot, done file, review) as the
  real `claude` CLI, sandboxed with the `claude` profile (`~/.claude`, `~/.claude.json` if present);
  `handedFrom` names the replaced worker, and the job is never auto-retried. Stuck (`bin/constance-stuck.mjs`):
  > 2x the scorecard's avgMs (floor 5 min) or 15 min with no file/log activity; orange card, one silent
  notify per job. Auto-handoff only at Milk >= 51 and every Claude meter < 70%; a click is refused at 90%.
  The owner's "Pause queue" is `ownerPaused` in goal-queue.json, separate from `paused` (a stop for the
  owner): nothing starts from a paused queue, not even Start next or a spare goal; Resume starts the next
  goal when she is free. Tests shorten the windows with `CONSTANCE_STUCK_IDLE_MS` / `CONSTANCE_STUCK_CHECK_MS`.
  Caution: the `claude` profile binds `~/.claude` and `~/.claude.json` writable inside the sandbox, so a
  sandboxed Opus can change Claude Code's own settings/hooks, which the owner's unsandboxed Claude Code
  later runs (open question, 2026-11-26).
  Since 1.58.0: auto-land is the default landing path (`constanceAutoLand`, on unless settings turn it
  off): a clean copy lands through `runLanding` in `bin/constance-autolandrun.mjs` — rebase, only the
  affected .test.mjs files its diff can reach, then the merge — instead of the whole-suite self-merge.
  Instances A, B and C share Devin's copy limit (20 by default): `bin/constance-instances.mjs` gives each its own
  state dir, branches and worktrees over one shared job counter, `copySlotsEverywhere()` counts every
  instance's live and held copies against one limit, and the count-and-launch decision takes the shared
  pool lock (`bin/constance-pool.mjs`) only when a sibling state dir exists. `decideStep` also gates a
  plan step on the pool: near the shared Claude limit later letters stop planning first, and the next
  free Devin slot goes to the instance with the most room. The ready queue runs deep: `scanTasks()`
  walks past blocked tasks (each keeps a waitReason), `fillSlots()` hands every free slot a ready task
  after each sweep, and the backlog refills it when it runs low.

  Since 1.60.0: read-only jobs (no files, no copy) still wait for memory room via `memoryAllows`
  (`bin/constance-handouts.mjs`). The panel card hides while the folder chooser or name box runs
  (`folderBrowser`/`nameAsker`, Panel.qml); `opened` and eager content keep every choice. Phone
  control is `bin/constance-phone.mjs`: off unless `constancePhone`, 127.0.0.1:8765, bearer
  `phone-token` (0600), /api/status|goal|pause|resume, via Tailscale Serve or SSH tunnel only.
  Per-agent keyring login is `bin/constance-keyring-login.mjs` (`constanceKeyringLogin`): host-side
  read of the one secret as a 0600 job-tmp file or env var, deleted after; no keyring/bus inside
  the sandbox. `bin/qml-root-required.test.mjs` guards root-requiring components. Landing retries
  6 rounds with random back-off, retesting after each rebase (`bin/constance-autolandrun.mjs`).
  The tokens meter appends "(N uncounted)" per job it can't match. Scratch dirs are notices, never
  strikes (`bin/constance-guard.mjs`); strikes expire after 20 clean (`bin/constance-strikes.mjs`).
  sizeHint ~3M tokens a job; REVIEW_BATCH 5; decideStep passes pace to nextStep.
  Since 1.67.0: long background runs are tracked in the handoff (`bin/constance-bgruns.mjs`,
  `C handoff run start|add|read`); a finished run moves the progress mark and `nextStep` never ends a
  goal while a tracked run is alive or finished unread. Job cards lay every line out in their Column
  (`bin/job-card-layout-qml.test.mjs`); the pill holds only the short status word. A rate-limited
  agent gets one Now-line sentence (pause `kind`, `rateLimitLines`) and judge() keeps it out until
  the retry time. The Now line says why the next queued goal didn't start (stopped, waiting for
  approval added). `bin/claude-login-log.mjs` logs Claude reading state changes and renewal
  attempts; `doctor` shows the last 7 days. Kilo jobs all failed the free-model guard this release
  (its free router answered as `kilo/reflection/beam-contributor`), so Constance did the items herself.
  Since 1.68.0: three same-reason failed jobs in a row pause an agent (`bin/constance-failstreak.mjs`,
  pause kind `fail-streak`, 6 h; counted in sweep after the kilo/agy/guard checks; refusals and
  done-file-less exits neither count nor clear; a clean job lifts it). `bin/constance-noworkers.mjs`
  says when no worker is available (board.noWorkers under the goal box, the start reply and log, the
  Now line while running). After Devin's catalog windows end, a model its live list marks exactly
  "Free" is used (`bin/free-models.mjs`, live-models.json `free`, `pickDevinModel({liveFree})`); the
  collector refetches the list once a window ends since the last fetch. `docs/kilo-free-check.md` is
  the read-only Kilo $0-model report (owner decides). `bin/job-card-render.test.mjs` renders the real
  job card offscreen in qml6.
