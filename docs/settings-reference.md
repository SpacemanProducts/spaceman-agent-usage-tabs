# Settings reference

Every setting Cook Meter (the bar tabs) and Constance (the C button) read, where it
lives, what it does, and which screen shows it.

## Where settings live

There are two stores, and the panel reads both:

- **Shell widget settings** — the keys declared in `manifest.json` under
  `barWidget.schema`/`defaults`, stored by Omarchy in `shell.json`. The panel reads
  them through `setting(key, fallback)` (host-injected; see `Panel.qml`).
- **Plugin settings** — `settings.json` in the state folder
  (`$XDG_STATE_HOME/omarchy/agent-usage-tabs/settings.json`, default
  `~/.local/state/...`). Written only by `bin/settings-set.mjs`, which the panel's
  `writeSetting()` calls; every panel switch lands here. When a key exists in both
  stores, **settings.json wins**; the shell.json value is only a fallback
  (`Panel.qml:107-117` and friends).

Defaults below are what the code applies when the key is missing or invalid.

## Bar and tabs

| Setting | Type | Default | Read at | Shown in | What it does |
|---|---|---|---|---|---|
| `tabOrder` | string (CSV) in shell.json; array in settings.json | the eleven core agents `claude,antigravity,grok,codex,copilot,cursor,opencode,kimi,kiro,devin,amp`, then catalog agents (`agents-catalog.json`) at the end | `Panel.qml:226` (via `TabOrder.ordered`), written by `settings-set.mjs` `applyOrder` (`bin/settings-set.mjs:164`) | Shell widget settings; gear → Settings → TABS (drag chips, "Reset order") | The left-to-right order of the agent tabs; ids left out are appended in default order and no tab is ever hidden by it. |
| `hiddenAgents` | array of agent ids | `[]` | `Panel.qml:112`, `bin/collect.mjs:500`, `bin/login-watch.mjs:35`, written by `settings-set.mjs` `applyHidden` (`bin/settings-set.mjs:152`) | Gear → Settings → TABS (one switch per agent) | Agent ids the user hid by hand; a hidden tab stays hidden across uninstall/reinstall until shown again. |
| `hideUninstalledAgents` | boolean | `true` (anything but literal `false` counts as on) | `Panel.qml:110-111`, `bin/collect.mjs:500`, `bin/login-watch.mjs:36` | Shell widget settings; gear → Settings → DISPLAY | Shows only tabs for agent CLIs found on this machine; off keeps uninstalled agents' tabs visible. |
| `refreshIntervalSec` | integer, 60–3600, step 60 | `300` | `PanelDataIO.qml:148` (collector timer), `Panel.qml:81` (staleness check, minimum 60 s) | Shell widget settings only | Seconds between collector runs that refresh `data.json`. |
| `notifyThreshold` | integer, 50–100, step 5 | `95` | `PanelDataIO.qml:144` → passed to `collect.mjs --notify` | Shell widget settings only | Percent used at which a session or weekly meter sends one desktop notification per window (`bin/collect.mjs:436`). |
| `showUnusedModels` | boolean | `true` | `PanelResetsLogic.qml:140-142` | Shell widget settings; gear → Settings → DISPLAY | Lists every model an agent can use (dimmed when unused/unavailable); off lists only models with recent use. Legacy alias `showAllClaudeModels` still works as the shell.json fallback. |
| `skipPermissions` | boolean | `true` | `Panel.qml:175-176`, used by the Start button in `PanelSubViews.qml:271` | Gear → Settings → START | The panel's Start button launches the default agent with its skip-permissions flag; off starts it without. |

## Alerts and sounds

| Setting | Type | Default | Read at | Shown in | What it does |
|---|---|---|---|---|---|
| `resetSound` | boolean | `true` | `Panel.qml:139-140`, `bin/constance-ctx.mjs:91` (collector volume for handoff refreshes) | Shell widget settings; gear → Settings → RESET CELEBRATION | Plays the cha-ching when a session or weekly meter resets. |
| `resetVolume` | integer 0–100 | `60` | `Panel.qml:141-143`, `PanelDataIO.qml:144`, `bin/constance-ctx.mjs:91`, written by `settings-set.mjs` `applyVolume` (`bin/settings-set.mjs:26`) | Shell widget settings; gear → Settings → RESET CELEBRATION (−/+ in steps of 10, play test) | Volume of the reset cha-ching. |
| `resetAnimation` | boolean | `true` | `Panel.qml:172-173` | Shell widget settings; gear → Settings → RESET CELEBRATION | Confetti burst over an agent's tab chip when one of its meters resets. |
| `autoOpenOnReset` | boolean | `true` | `Panel.qml:116-117`, `Panel.qml:128-137` | Shell widget settings; gear → Settings → RESET CELEBRATION | Briefly opens the panel on the resetting agent's tab (no keyboard focus) and closes it after ~5 s. |
| `angryRobot` | boolean | `true` | `Panel.qml:167-170` | Gear → Settings → ALERTS | The bar robot turns theme-red while the default agent has a limit used up. |
| `handoffNote` | tri-state: `true` / `false` / unset | unset = ask the first time a session meter hits 90% | `Panel.qml:146-147`, `bin/handoff.mjs:165-181` (`maybeWriteHandoff`), `bin/collect.mjs:453` | Gear → Settings → ALERTS (switch), plus the first-run Allow/Not now/Never question | Writes `handoff/HANDOFF.md` in the most recently used repo when a session meter passes 90%, once per usage window; `false` never writes, unset asks once. |
| `welcomeDismissed` | boolean | unset = show | `Panel.qml:192,197` | First-run welcome screen ("Got it") | Set by the welcome screen's dismiss button; until then the welcome view opens on the first panel open. |

## Constance — lead, workers, sandbox, queue

Constance settings live only in `settings.json` (except `constancePractice`,
`constanceUseItOrLoseIt`, `constanceMilk` and `constanceBrain`, which the panel
can also fall back to shell.json via `setting()` — `PanelConstanceState.qml:117-118,271-272,322,366-367` —
though none of them are in the manifest schema).

| Setting | Type | Default | Read at | Shown in | What it does |
|---|---|---|---|---|---|
| `constancePractice` | boolean | `false` — only a literal `true` turns it on; missing or unreadable settings.json means OFF (`bin/constance-ctx.mjs:231-234` (`practiceMode`)) | `bin/constance-ctx.mjs:231-234`, `PanelConstanceState.qml:117-118` | Constance screen (Practice switch beside Start) | Dry run: she plans and picks agents, but `delegate` only logs the prompt — nothing launches and nothing changes. |
| `constanceMilk` | integer 0–100, snaps to steps 0/25/50/75/100 | `25` (`DEFAULT_MILK`, `bin/constance-milk.mjs:10,26-34`) | `bin/constance-milk.mjs:27`, `bin/constance-week.mjs:46`, `bin/constance-stuckrun.mjs:76`, `bin/constance-commands.mjs:255`, `PanelConstanceState.qml:318-321` | Constance screen ("Lead Chef intensity" slider) | How much work she keeps for herself on the paid plan vs. delegates to free agents; also steers weekly pacing drift and Opus takeover (`autoTakeoverOn` at milk ≥ threshold). Never weakens sandbox or guardrails. |
| `constanceBrain` | string: `claude`, `antigravity`, `grok`, `codex`, `copilot` | `"claude"` (anything unknown falls back, `bin/constance-brain.mjs:43-54`) | `bin/constance-brain.mjs:43-54` (`pickBrain`), `bin/constance-ctx.mjs:106-124` (`brainNow`), `PanelConstanceState.qml:366-367` | Constance screen (brain picker) | Which agent's CLI runs her planning brain; a non-Claude brain also needs its opt-ins below and is then excluded from worker duty (`bin/constance-ctx.mjs:214-220`). |
| `constanceBrainModel` | string (model id or name) | unset — the agent's flagged/default/first usable live model (`bin/constance-brain.mjs:71-89`, `bin/constance-leadpick.mjs:175-182`) | `bin/constance-brain.mjs:80`, `bin/constance-leadpick.mjs:175` | Constance screen (Lead Chef model chips + "Auto", `PanelLeadChefPicker.qml`, hosted `PanelConstance.qml:309`) | Overrides which model a non-Claude brain runs her steps on; "Auto" clears it. Ignored (with the reason said) when it doesn't match a usable model in `data.json`. |
| `constanceBrainConfirmed` | boolean | `false` — only literal `true` counts (`=== true`, `bin/constance-leadpick.mjs:35`) | `bin/constance-leadpick.mjs:35`, written by `settings-set.mjs` `applyBrainConfirmed` (`bin/settings-set.mjs:82-86`) | Constance screen ("Keep it" chip beside the lead pick, shown only while the automatic pick asks — `PanelLeadChefPicker.qml:109-128`) | Skips the one-time ask to confirm the automatically picked default lead brain; without it an automatic pick asks once. An explicit `constanceBrain` pick never asks. |
| `constancePlanPicks` | object `{ agentId: { plan, at } }` | `{}` | `bin/collect.mjs:430` → `bin/plan-signals.mjs` → `applyPick` (`bin/plan-detect.mjs`), written by `settings-set.mjs` `applyPlanPick` (`bin/settings-set.mjs:93-105`) | gear → Settings → TABS (candidate chips under each agent's "Plan:" line, `PanelPlanPick.qml`, hosted `PanelSettings.qml:187-197`) | The owner's per-agent plan pick (claude, codex, grok, antigravity, copilot only — `PLAN_PICK_AGENTS`, `bin/settings-set.mjs:89`), used when plan detection can't tell tiers apart; picking a candidate writes `{ plan, at }` for that agent. |
| **Security:** `constanceKeyringAgents` | array of agent ids | `[]` (`bin/constance-ctx.mjs:172-175`) | `bin/constance-ctx.mjs:173`, `bin/constance-sandbox.mjs`, `bin/constance-brain.mjs:27-41`, written by `settings-set.mjs` `applyKeyringAgent` (`bin/settings-set.mjs:115-126`) | gear → Settings → SANDBOX ACCESS ("… may use the desktop keyring" switches for copilot, cursor, antigravity — `PanelSettings.qml:206-224`) | **Security:** lets a keyring-login agent (antigravity, copilot, cursor) run sandboxed through a D-Bus proxy that passes `org.freedesktop.secrets` — but the Linux keyring has no per-app rules, so the agent can read **every** secret in it, not just its own login. Required before `constanceBrain` can be `antigravity` or `copilot`, and before copilot can be a brain or a sandboxed worker. |
| **Security:** `constanceKeyringLogin` | object of agent id → `true` | `{}` (off for every agent) | `bin/constance-keyring-login.mjs` (`prepareLogin`), `bin/constance-handouts.mjs` `launchJob`, written by `settings-set.mjs` `applyKeyringLogin` (`constanceKeyringLogin <agent> <true\|false>`) | gear → Settings → SANDBOX ACCESS ("… pass only its own login into the sandbox" switches for copilot, cursor, antigravity) | **Security:** the safer keyring path: the host reads only that agent's one login and hands it to the job as a 0600 file in the job's temp folder or an environment variable, deleted after the job and never logged. The sandbox never gets the keyring or its bus. An agent that can't take its login this way is reported, not faked. |
| **Security:** `constanceBrainUnsandboxed` | array of agent ids | `[]` (`bin/constance-brain.mjs:27-41`) | `bin/constance-brain.mjs:48-52`, written by `settings-set.mjs` `applyBrainUnsandboxed` (`bin/settings-set.mjs:135-147`) | gear → Settings → SANDBOX ACCESS ("… brain may run outside the sandbox" switches for grok, codex, copilot — `PanelSettings.qml:225-239`) | **Security:** lets `grok`, `codex` or `copilot` run her brain steps **on the host, outside bubblewrap** — no sandbox, empty-home or git-protection guarantees for those runs (copilot also needs `constanceKeyringAgents`). Without the entry she silently stays on Claude Code. |
| **Security:** `constanceSandboxLevels` | array of `{agent, project, level, extraRead, network, setAt, expiresAt}` | `[]` = every agent Strict (`bin/constance-levels.mjs:119`; anything malformed, expired or outside a real folder falls back to Strict) | `bin/constance-levels.mjs:119` | `C levels set/show` CLI (`bin/constance-levels-cli.mjs`, wired `bin/constance-commands.mjs:316`); no panel control yet | **Security:** per agent and project sandbox level: Strict (today's rules), Extended (named extra read paths or network, listed one by one), Host (one agent, one folder, expires within 24 h). Extended/Host weaken the sandbox; never set for you. |
| `constanceMaxCopies` | integer 1–20 | unset — each agent's cap applies (Devin 20, a configured ceiling Devin hasn't confirmed: if it refuses a session the job waits held and the refusal is logged; kilo 2, everyone else 1; `bin/constance-ramp.mjs:12-15,33-42`) | `bin/constance-ramp.mjs:33-41`, via `copyLimit`/`limitOf` at `bin/constance-ctx.mjs:230` | not in Settings yet (CLI: `settings-set.mjs maxCopies <n>` with no agent) | Lower the copy limit for **every** copy-capable agent at once; a bad value is ignored. |
| `constanceMaxCopiesByAgent` | object `{ agentId: int 1–20 }` | `{}` | `bin/constance-ramp.mjs:39`, written by `settings-set.mjs` `applyMaxCopies` (`bin/settings-set.mjs:38-47`) | Constance board → per-agent copies −/+ stepper (`PanelConstanceBoard.qml:943-980`) | Per-agent copy limit; only agents with a `CAPS` entry (devin, kilo) can run copies, and the value is capped at that agent's published max. |
| `constanceLaneCost` | number (session-share fraction) | `0.08` (`LANE_COST`, `bin/constance-week.mjs:26,127`), clamped to 0.01–0.5 | `bin/constance-week.mjs:127` | not in Settings yet | Assumed session-limit share one extra backlog "lane" costs when weekly pacing decides how many lanes fit. |
| `constanceMaxLanes` | integer | `4` (`MAX_LANES`, `bin/constance-week.mjs:27,136`), clamped 0–10 | `bin/constance-week.mjs:136` | not in Settings yet | Cap on extra read-only backlog lanes while the week is behind pace (never above the hard cap of 10). |
| `constanceUseItOrLoseIt` | boolean | `true` (`!== false`, `bin/constance-spare.mjs:49`) | `bin/constance-spare.mjs:49,66`, `bin/constance-driverloop.mjs:543`, `bin/constance-statusview.mjs:218`, `PanelConstanceState.qml:271-272` | Constance screen ("Use it or lose it" chip, `PanelConstance.qml:291-294`) | When a reset is near and an agent has room it won't use in time, she spends it on real backlog work — at most one backlog-only goal per reset window (`spare.json`). Off leaves leftover room alone. |
| `constanceSelfMerge` | boolean | `true` (`!== false`, `bin/constance-landing.mjs:105`) | `bin/constance-landing.mjs:105` | not in Settings yet | Clean copy jobs self-merge after the project's real suite passes sandboxed; `false` leaves every job for her normal review. |
| `constanceAutoLand` | boolean | `true` (`!== false`, `bin/constance-autoland.mjs:14-16`) | `bin/constance-autoland.mjs:15`, `bin/constance-landing.mjs:150,281-283` | not in Settings yet | Lets a finished copy land itself when the guard is clean, the diff is inside its allowed files, and the *affected* tests pass (full suite still runs every 10 landings). Independent of `constanceSelfMerge`: auto-land can run without a project test command. |
| `constanceDevinPlanQuota` | boolean | `false` — missing setting means off (`bin/devin-model.mjs:141`) | `bin/devin-model.mjs:141` (via `pickDevinModel`'s settings arg) | gear → Settings → DEVIN ("Devin may use my plan quota" switch, `PanelSettings.qml:198-205`) | After Devin's free model windows in `model-catalog.json` have all ended and Devin's live list marks no model Free (a Free-marked model is used first, `bin/free-models.mjs`), `true` lets Devin keep working on the owner's **paid plan quota** — it runs with no `--model` (Devin's own default), `free:false` — but only when the caller vouches its limits are readable (`limitsReadable === true`); otherwise Devin is off for Constance. Opt-in only because it spends plan quota. |
| `constanceBrainEffort` | string: `low`, `medium`, `high`, `xhigh`, `max` (`EFFORTS`, `bin/agy-headless.mjs:15`) | unset = agy's own default; anything not in `EFFORTS` omits the flag (`bin/constance-brain.mjs:159-166`) | `bin/constance-brain.mjs:159` (via `settings.constanceBrainEffort`, only when `constanceBrain` is `antigravity`) | not in Settings yet | Reasoning effort for her brain steps when the brain is Antigravity (`agy --effort`); a brain pick or `effort` option overrides it per run. |
| `constanceWorkerEffort` | string: same `EFFORTS` values | unset = agy's own default; anything not in `EFFORTS` is ignored (`bin/constance-handouts.mjs:432-434`) | `bin/constance-handouts.mjs:432` (`jobLaunchOpts`, Antigravity workers only) | not in Settings yet | Reasoning effort passed to Antigravity worker launches (`agy --effort`); a job's routed model is still checked against agy's live list. |
| `constanceFirstRunDone` | boolean | unset = the first-run card shows | `bin/constance-firstrun.mjs:90,100`, surfaced by `bin/constance-statusview.mjs:174-176` | First-run card on the Constance screen ("Confirm", `PanelFirstRunCard.qml:107`, hosted `Panel.qml:797`) | Set by the card's confirm. Until it is `true`, a real (non-practice) job may not launch (`mayLaunchReal`); the card itself shows the picked brain, per-agent plans and the sandbox level once. |
| **Security:** `constanceClaudeWorker` | boolean | `false` (off) | `bin/constance-ctx.mjs:209-211` → `judge()` (`bin/constance-agents.mjs:99-108`), written by `settings-set.mjs` `applySetting` | not in Settings yet (CLI: `settings-set.mjs constanceClaudeWorker <true\|false>`) | **Security:** off, Claude is only ever the Lead Chef — `judge()` refuses it as a worker. On, Constance may hand Claude worker jobs, sandboxed with the claude profile, which binds `~/.claude` and `~/.claude.json` writable inside the sandbox — so a worker could change Claude Code's own settings and hooks that the owner's unsandboxed Claude Code later runs — and it spends the paid Claude plan. Never switched on for you. |

Sandbox note: workers always run in bubblewrap (`bin/constance-sandbox.mjs`) —
writable = the project, the agent's own profile folders, a per-job /tmp; home is
an empty tmpfs, no bus/ssh-agent/display, and all git data plus `.constance/` is
read-only. `extraRw` in `sandboxArgs` (`bin/constance-sandbox.mjs:154-197`) is an
internal parameter for non-seated account login homes — it is **not** a
settings.json key, and it refuses anything that could reopen the home folder or
the read-only binds.

## Advanced

These are read by the code but are not ordinary user settings.

| Setting | Type | Default | Read at | Shown in | What it does |
|---|---|---|---|---|---|
| `CONSTANCE_INSTANCE` | env var `A`\|`B`\|`C` | unset = the base state dir | `bin/constance-ctx.mjs:28-32` | not in Settings yet | Runs a second/third Constance on its own state dir (`-b`/`-c` siblings); see `docs/parallel-constances.md`. |
| `CONSTANCE_PROC`, `CONSTANCE_RAMP_GAP_MS`, `CONSTANCE_TOKENS_GAP_MS`, `CONSTANCE_*_WAIT_MS`, `CONSTANCE_STUCK_*`, `CONSTANCE_NO_NOTIFY`, `CONSTANCE_NOTIFY_CMD`, `CONSTANCE_FULLSUITE_FORCE`, `CONSTANCE_SELFMERGE_SUITE_DELAY_MS`, `CONSTANCE_WORKTREES`, `CONSTANCE_ACCEPT_WAIT_MS` | env vars | various | `bin/constance-ramp.mjs:56-73`, `bin/constance-ctx.mjs`, driver/status files | not in Settings yet | Test and operator knobs (fake `/proc`, timing overrides, notify command override); not meant for daily use. |

Not ours: `bin/qwen-usage.mjs:92` also reads `settings.json`, but that is the
**Qwen agent's own** config file (for its runtime dir), not a Cook Meter setting.
The same goes for the other agents' own files:

- `bin/grok.mjs:29` reads Grok's own `~/.grok/settings_cache.json` (`$GROK_HOME`
  honoured) for `settings.subscription_tier_display` — the plan name on the tab.
- `bin/plan-signals.mjs:94-108` (`grokSignals`) reads that same Grok
  `settings_cache.json` payload for plan detection.
- `bin/plan-detect.mjs:86-87` picks Grok's `settings.subscription_tier_display`
  out of the signals those readers collected, as a plan-report candidate.

## Settings not shown in the Settings screen

Everything below is read from `settings.json` but has no control in the gear
Settings, the Constance screen, or the Constance board today — a follow-up job
can surface them:

- `notifyThreshold` — shell widget settings only (not the gear panel).
- `refreshIntervalSec` — shell widget settings only (not the gear panel).
- `constanceSandboxLevels` — set through the `C levels` CLI, not the panel;
  **Security:** exposing it needs the level controls from item 8.
- `constanceMaxCopies` (the all-agents fallback; the per-agent
  `constanceMaxCopiesByAgent` *is* shown on the Constance board).
- `constanceLaneCost`
- `constanceMaxLanes`
- `constanceSelfMerge`
- `constanceAutoLand`
- `constanceBrainEffort`
- `constanceWorkerEffort`
- `constanceClaudeWorker` — **Security:** CLI only for now.
- `CONSTANCE_INSTANCE` and the other `CONSTANCE_*` env knobs (operator/test only;
  likely stay undocumented in the UI on purpose).
