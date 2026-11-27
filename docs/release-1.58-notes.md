# Release 1.58.0 — draft notes

Source: `git log constance-next` since 27721df. One line per landed change:
file, what it does, wired status.

## constance.mjs split

- bin/constance-ctx.mjs — shared store/argv/settings/job helpers; wired into
  constance.mjs on constance-next.
- bin/constance-statusview.mjs — status/board payload, token keeping,
  leverage/ratio samplers; wired into constance.mjs.
- bin/constance-driverloop.mjs — drive loop, heartbeat, nextStep, afterGoal;
  not wired yet.
- bin/constance-handouts.mjs — handOut()/launchJob() and ready-queue slots;
  not wired yet.
- bin/constance-stuckrun.mjs — stuck check + "Give it to Opus" handoff; not
  wired yet.
- bin/constance-commands.mjs — CLI command dispatch (job 403); landed on
  constance-next, wiring pending.

## New standalone modules (pure logic, test-covered; not yet called by
constance.mjs unless noted)

- bin/constance-autoland.mjs — auto-land decision when a copy's own checks
  pass; runner-injected.
- bin/constance-affected.mjs — maps changed files to the tests they can
  affect.
- bin/constance-culprit.mjs — bisects landings to name the merge that first
  broke failing tests.
- bin/constance-firstreview.mjs — cheap read-only first review; riskOf()
  flags plumbing diffs.
- bin/constance-instances.mjs — Constance instances A/B/C, separate state
  dirs.
- bin/constance-pool.mjs — shared Devin-session pool (default max 10).
- bin/constance-slots.mjs — agent-side session slots vs copy slots.
- bin/constance-slotsampler.mjs — records slot state per sweep to
  slots.jsonl.
- bin/constance-waitlog.mjs — per-task wait reasons, logged on change only.
- bin/constance-improvesteer.mjs — diffs two productivity records to check a
  fix moved its number.
- bin/constance-selfimprove.mjs — free Devin names top-3 fixes near goal end;
  feeds next goal's planning.
- bin/constance-overview.mjs — per-instance dashboard row data; panel wiring
  pending.
- bin/constance-productivity.mjs — per-goal productivity-<id>.json with
  honest nulls.
- bin/constance-devinmetric.mjs — Devin-slot fullness metric and idle
  reasons.
- bin/constance-tidyup.mjs — "no idle ending" tidy-up for leftover checklist
  items.
- bin/constance-prodreport.mjs — "Copy productivity report" text for the
  owner.

## Existing modules changed

- bin/constance-ramp.mjs — copyLimit reads settings.constanceMaxCopies.
- bin/constance-ratio-report.mjs — ratioReport() takes optional
  sessionSpentPct.
- bin/constance-stuck.mjs — low-noise stuck detection (limits, idle
  signature, check gaps).
- bin/constance-queue.mjs — scanTasks() ready/waiting split with per-age
  reasons.
- bin/settings-set.mjs — applyMaxCopies() signature extended.
- Panel.qml — KeyboardPanel `yielding` while folderBrowser/nameAsker run
  (wired).

## Tests and docs

- New tests: fakepool (60-job fake-clock sim), landrun, instancepool,
  panel-yielding, loop-copies (Devin scenarios split from constance.test.mjs),
  testkit shared setup, plus one .test.mjs per new module above.
- Self-merge-suite fixes: progress.deep, sandbox-readonly, security, sandbox,
  handoff-drive, donefile, opus, opus-bench, e2e-panel-data tests.
- All Panel.qml source-reading tests made split-proof via recursive .qml
  concatenation.
- docs/parallel-constances.md — state dirs, shared pool, coordination for
  instances A/B/C.
