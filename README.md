# Cook Meter

**Know exactly when you can go cook.** (Plugin id and repo: `spaceman.agent-usage-tabs`.)

> **The idea:** a dashboard for developers in flow state. One glance at the bar shows every
> agent's limits, and a celebration fires the moment a reset lands.

## See it

![A regular session reset](docs/regular-reset.gif)

*A scheduled reset: Claude Code's session meter reset on time, so its chip flashes green with a burst of confetti.*

![A surprise Antigravity reset](docs/surprise-reset.gif)

*A surprise reset: an Antigravity meter dropped before its reset time, so the chip flashes gold with two shockwave rings and a burst of rainbow confetti.*

GIFs have no sound. The real thing plays a short cha-ching for a normal reset (and a jackpot for a surprise).

Cook Meter is an [Omarchy](https://omarchy.org) bar plugin (its plugin id and repo are still
`spaceman-agent-usage-tabs`, so existing installs and links keep working) that shows how much of your AI coding
agents' usage limits you have used: one bar icon, one panel, and a tab for every agent
you have installed.

![The panel on the Claude Code tab](docs/screenshot.png)

Dark and light themes, live (folder names blurred for privacy):

![The tabs view in a dark theme](docs/tabs-dark.png)
![The tabs view in a light theme](docs/tabs-light.png)

The header has four square buttons, all the same style: **+** (add an account), **>_** (start your default agent), **C**
(Constance) and the gear (settings). All four open as **their own screen**: the agent chips and usage meters are
hidden, only that screen's options are shown, and a **Back** button in the header returns to the normal view.

## What's new in 1.64.0

A Constance round of honest sign-ins and live pause reasons —
full detail in [CHANGELOG.md](CHANGELOG.md):

- **An expired Claude sign-in is said plainly** (`bin/claude-login.mjs`,
  `bin/collect.mjs`): the tab reports the lapsed login instead of stale meters,
  and a goal paused on it names the expiry in its reason.
- **Pause reasons stay live and honest** (`bin/constance-driverloop.mjs`,
  `bin/constance-wall.mjs`): a paused goal's reason is rewritten every driver
  cycle, wall notes written by another brain don't leak into this one's, and a
  reset more than a day away shows its date instead of a bare clock time.
- **The plugin folder is never a project** (`PanelPickersLogic.qml`): folder
  candidates and saved goals pointing at it are filtered out, and a saved goal
  that does gets a calm warning instead of silently launching inside the plugin.
- **Optional phone-server unit** (`systemd/constance-phone.service`,
  `docs/remote-control.md`): a systemd --user unit that runs the phone server
  at login is documented for anyone who wants it; nothing changes by default.

Since the 1.64.0 release, on this branch:

- **Plain reasons with one next step** (`bin/constance-reasons.mjs`): every
  agent she can't use, every failing `constance doctor` check and a paused goal
  carry a plain-words reason and a single next step — on her board, in the
  doctor report and in `status`.
- **Network hiccups don't fail a goal** (`bin/constance-netretry.mjs`): a brain
  run that dies on a connectivity error is retried with backoff and never counts
  toward the failure limit; if its own report still can't be written, Constance
  rebuilds a plain final report from the handoff, the job log and the commits.
- **The phone page shows the queue** (`bin/constance-phone.mjs`): the status it
  serves now lists the queued goals read-only (`pending`, or `waiting-owner`
  for a goal still waiting on laptop approval); approving, reordering and
  starting one stays on the laptop.
- **Faster status** (`bin/constance-statusview.mjs`): `status --brief`, the
  slim read the lead takes between steps, builds its small payload directly
  instead of trimming the panel's full one.

1.62.0 (the release before) added safer phone control, per-agent keyring login
and a sturdier landing path.

## Quick start (new to Omarchy?)

Omarchy is a Linux desktop with a bar across the top of the screen. This plugin adds an
icon to that bar. Click it to open the panel above.

**1. Check your machine (optional but recommended):**

`node bin/install-check.mjs` (from a clone of this repo, or
`node ~/.config/omarchy/plugins/spaceman.agent-usage-tabs/bin/install-check.mjs` after
installing) tells you in plain words whether everything the plugin needs is there — it
lists what is missing and what only unlocks optional features. It changes nothing.

**2. Install it - one command, in a terminal:**

```
omarchy plugin add https://github.com/SpacemanProducts/spaceman-agent-usage-tabs.git --enable
```

From a local copy of the repo instead: `omarchy plugin add /path/to/spaceman-agent-usage-tabs --enable`.
Setting it up for the first time on a fresh machine? [SETUP.md](SETUP.md) walks through
every requirement and sign-in, step by step.

**3. Click the robot icon in the bar.** Each tool you have installed gets a tab. Tools you
haven't installed are hidden, and a new one shows up on its own the next time the panel
refreshes (every 5 minutes). The number beside the icon is your default agent's (the first tab):
its session usage, or its weekly when that is higher, colored like its chip.

**4. Sign in to the tools you want to see.** A tab for a tool you aren't signed in to says
so in one line. These need a login first:

| Tool | Sign in with |
|---|---|
| Claude Code | `claude` (then `/login`) |
| Antigravity | `agy` |
| Grok | `grok login` |
| Codex | `codex login` |
| Copilot | `copilot login`, and `gh auth login` for the usage numbers |
| Cursor Agent | `agent login` |
| Kimi | `kimi login` |
| Kiro | `kiro-cli login` |
| Devin | `devin auth login` |
| Amp | `amp login` |

**No login needed:** OpenCode (its free models just work).

## What it does

**In the bar**
- A number next to the icon, like the battery: the highest *session* usage across your
  agents. Its color moves smoothly from green (0%) through yellow and orange to red (100%).

**The tabs**
- One tab per installed agent, with full names, in an order you choose.
- Each tab chip shows two meters at a glance: the **outer border is the session meter** and
  the **inner fill is the weekly meter**. Each is colored on one smooth
  gradient, green at 0% to red at 100%, gray when there is no data. An agent with one meter uses it for both. The selected tab has a
  thicker border.
- Tabs for agents that aren't installed are hidden; they appear automatically once you
  install the tool, with a one-time notification. You can also hide any installed tab on
  purpose (in the gear settings), and it stays hidden until you turn it back on.
- A **gray** tab always says why in one short line: its own status (for example *Limits unavailable* or, for Claude Code used
  without a plan login, *In use, but no Claude plan login found*), *Not installed*, *Not signed in*, or *No usage source* (the agent
  doesn't report limits here). A monthly or credit-style meter still colors the chip. Gray with "unsure" means the reading is out of date.
- **Under that line, one small button goes straight to the fix:** **Install** opens a terminal running the agent's official install
  command, **Sign in** opens a terminal running its login command, and **Add key** (bring-your-own-key agents) opens the agent's
  official page for API keys. Every command comes from the agent's own docs (sources in `fixes.js`); where the docs give no Linux
  command (Kiro's install, the archived Kimi CLI, DeepSeek Harness), the button opens the official setup page instead. Sign-in that
  only happens inside a session (`/login`) says so in the button's tooltip.
- **A window is reset the moment its reset time passes:** the chip, the bar number and the tab drop to 0% ("Reset, waiting for
  fresh data") right away, with no stale red left, and fresh data is fetched.
- When a hidden agent signs in for the first time, you get a one-time "now available" notice.

**Inside a tab**
- **Limits:** session, weekly and monthly meters, each with a reset countdown and the exact
  local reset time (`resets in 3d 2h · Tue Nov 24, 3:12 AM`).
- **Models:** every model the agent can use, over the last 7 days for Claude Code and Antigravity. Raw ids get readable names;
  Antigravity's background worker models (like `gemini-flash-worker-agy`) are grouped as **Background workers**, and tokens
  Antigravity didn't name a model for show as **Unlabeled usage** (hover for why). Models in use come first; unused ones are
  dimmed with a 0; models your plan can't use say *unavailable* (never 0); models with an
  announced removal carry an amber *removing Dec 14* badge. Long lists show 8 rows with a
  "N more models" toggle.
- **Tokens by day:** a collapsible section, closed by default, with today's total always
  visible.
- **Last 30 days:** a small bar chart of the agent's daily tokens over the last month, in the
  tab chip's own meter color; days with no reading stay empty.
- **Plan and free-tier notes** from what each tool itself reports (see below).
- **One calm status line** instead of an error card when a tool has no data. If a tab can't
  read its data, or the data doesn't look right, it says **"Data looks wrong"** and the
  details go to a log (see *Report a problem*).
- Claude's tab adds a **Fable Weekly** meter only when your account reports one. A **Resets**
  line (banked limit resets) appears only when the agent reports them; see the known gap below.

**Plan notes, per agent** (shown only from what the tool reports)

| Agent | What it shows |
|---|---|
| Copilot | The plan name (a Free account is told apart by GitHub's `access_type_sku`, not `copilot_plan`, which says "individual" for it too). Meters for what the plan limits: **Chat and agent requests** (shared plan quota) and **Editor autocomplete** (not used by the CLI), plus premium requests when the plan includes them. A plan with nothing limited shows its reset date. |
| Antigravity | One bar per pool and window that Google reports (Gemini and Claude/GPT), a 5-hour **Session** bar beside the weekly one whenever Google sends one. A Free plan reports only the Claude/GPT weekly bucket. The Claude/GPT weekly pool was verified on a real Ultra account. Google sends the Gemini pool only to a request that names a current Antigravity CLI version, which the plugin does. |
| OpenCode | A note that free models have an unpublished daily limit. |
| Kimi | Whichever windows your login reports; nothing without a login. |
| Kiro | A credits meter (used of the monthly total) with its reset date. |
| Amp | Its 7-day token total from `amp usage --details`. The credit balance and dollar costs it also prints are never shown. |

**Alerts and the reset celebration**
- **Each alert fires once per usage window, per agent:** one notification when a session or weekly limit first passes the threshold
  (95% by default, adjustable), one when the limit is hit (100%), and one celebration per reset. What already fired is remembered
  across restarts and forgotten only when that window resets, so a meter that stays high, flickers or briefly fails to load
  never repeats an alert. Every notification (alerts, resets, notices) closes by itself after about 8 seconds.
- **Angry robot:** while your default agent is at 100%, the bar robot gets angry eyes in the theme's red. It goes back to normal
  by itself when the limit resets or frees up. Switch it off under **Alerts** in the gear settings.
- When a session or weekly meter drops by more than 50 points, that's a reset, and you
  get a short celebration: the panel opens on that agent's tab (**without taking keyboard
  focus**), confetti bursts over its chip while the chip flashes green, a short cha-ching
  plays, and a desktop notification with a cash-burst picture says "*Agent* reset. Go cook."
  The panel closes itself after about 5 seconds.
- **Surprise resets (Antigravity):** if an Antigravity meter drops by more than 50 points
  *before its recorded reset time has arrived* (by more than 5 minutes), it was reset early,
  and that gets its own celebration, kept separate from the normal 5-hour and weekly ones: a
  much bigger burst of gold and rainbow confetti with two gold shockwave rings over the chip,
  a longer animation, a gold chip flash, a jackpot sound (a coin cascade under a rising
  fanfare) instead of the cha-ching, and its own notification picture.
  **The wording stays honest.** The plugin can only see your own meters, so by default the
  message says what it knows: "Antigravity just reset early, go cook." Only if
  [agyresets.com](https://agyresets.com/) (a free tracker of the Antigravity team's reset
  announcements; not affiliated with Google) has an announcement from about that time that
  covers your plan and that meter does it say "Google just reset everyone, go cook.", crediting
  the announcer. If the lookup finds nothing or fails, the honest wording stands.
  Agyresets is asked only when a surprise is detected, and nothing about you is sent. A drop
  after the reset time is a normal reset. A surprise is never claimed without a readable
  previous reset time, and other agents never get one (an early drop on them is more likely
  you spending a banked reset yourself).

**The gear icon** in the panel header opens the settings view (shown below), grouped under headings:
**START** (skip permission prompts), **DISPLAY** (hide uninstalled agents, show unused models),
**ALERTS** (write a handoff note near the limit, angry robot when the default agent is out),
**RESET CELEBRATION** (the animation, opening the panel on
reset, the sound and its volume, and **Test session reset**, **Test weekly reset** and **Test surprise reset** buttons
that replay each celebration any time), **TABS** (a switch per agent, **Reset order**, **Re-check plans**
and each agent's detected plan), **CONSTANCE** (a **Check setup** run of `constance doctor`, her
worker and landing switches, copy and lane limits, effort pickers and the sandbox-levels summary),
**DEVIN** (may use plan quota), **SANDBOX ACCESS** (the keyring and unsandboxed-brain opt-ins) and
**DATA** (export the usage history as a CSV file).

![The gear settings view](docs/settings.png)

**Only plan limits, usage and resets are shown.** Purchasable credit balances, overage,
on-demand spend and top-ups are deliberately never displayed.

### Multiple accounts and the + button

If an agent has more than one signed-in account in Omarchy's own account list (`omarchy agent account`),
its tab lists each account: label, plan, an ACTIVE mark, and its own session and weekly meters. The tab
chip, the bar number (for the default agent) and the alerts use the worst meter across the accounts, and a reset celebration
names the account that reset. The plugin only reads Omarchy's usage records through
`omarchy-agent-account-list`; it never reads or stores credentials, and email addresses are dropped.

The **+** button opens a short picker first (Claude Code, Codex or Grok, the agents Omarchy can add an account for), and
only then runs Omarchy's add-account flow for the one you choose, in a terminal. It asks for a name if you already have
an account for that agent.

![The add-subscription picker](docs/add.png)

![Two accounts on one agent (illustrative: staged data)](docs/accounts.png)

*Two accounts on Claude Code, with made-up labels and numbers: this machine has one account per provider, so this view is staged.*

### Start the default agent in a folder

The **>_** button opens a screen with a folder picker: your recent git repos first (the last one used is
preselected), then **+ New project** (made in `~/Projects` with git set up), then **Browse...** (any folder; a plain folder is used as it
is, no `git init`). **Start** opens your default agent (the first tab) in a normal tiled terminal in that folder, the same window
Omarchy's own launcher uses. The two buttons share one list, so a repo you open from either becomes the last one in both.

The robot's **right-click** on the bar and the **keyboard shortcut** are unchanged: they start the default agent at once, with no picker.

Dark and light:

![The Start picker in a dark theme](docs/start-dark.png)
![The Start picker in a light theme](docs/start-light.png)

### Constance, the quarterback

The big **C** button opens **Constance**. Tell her a goal once, in plain words ("add a dark mode switch"), pick
the folder, and press **Give it to Constance**. Her brain — the Lead Chef — can be Claude, Codex, Grok, Antigravity or Copilot:
you pick it under **Brain** (setting `constanceBrain`), and with no pick a default lead is chosen from the plans your agents'
logins report (`defaultBrain` in `bin/constance-leadpick.mjs`, called from `bin/constance-ctx.mjs`). She breaks the goal into
pieces, hands the routine ones to free agents, reviews everything that comes back, and writes a short report. She only runs when
you give her a goal.

- **Who she uses:** only agents that are installed, signed in, readable, under every limit (below the red line, 85%) and free.
  Claude works as a worker only when you turn on "Claude may work as a worker" in Settings (`constanceClaudeWorker`); bring-your-own-key
  agents are never used, and Devin only on a free model while one of its catalog free windows is open (`bin/devin-model.mjs`
  picks whichever open window ends latest and matches a model your installed CLI lists); after every window has closed she uses a
  model Devin's own live list marks Free (`bin/free-models.mjs`; the collector refetches that list once a window ends, and the
  agent row says "free model X from its live list"); with none listed Devin is off unless you turn on "may use my Devin plan
  quota" (`constanceDevinPlanQuota`), which spends your paid plan. She re-checks right before every handoff, and no agent is the
  default.
- **Repeated failures pause an agent:** three jobs in a row failing for the same reason (the Kilo free-model check, the same
  Antigravity run-check reason, a guardrail break) pause that agent for 6 hours (`bin/constance-failstreak.mjs`); the Now line
  says "Kilo Code paused: 3 jobs in a row failed the free-model check." and a later clean job clears it.
- **No free workers:** when no worker is available she says so under the goal box before you start, in the start reply, and on
  the Now line while the goal runs: "No free workers: the Lead Chef will do all the work and spend Claude tokens."
  (`bin/constance-noworkers.mjs`).
- **Sandbox:** every agent she starts runs inside bubblewrap (`bwrap`), because its permission prompts are off. It can write only
  the project folder, its own config and login folders, and a fresh temp folder. The rest of the system is read-only and your home
  starts empty: `~/.ssh`, `~/.config` (outside its own folder), Documents, your other projects, other agents' logins and Claude's
  login aren't there. It gets no session bus, ssh-agent or display, and the project's `.git/config` and `.git/hooks` are read-only so
  it can't plant a command that runs later outside. Copilot, Cursor and Antigravity keep their logins in the desktop keyring, and
  the Linux keyring can't limit an app to its own entry. So they are off until you list them in `settings.json`: either
  `"constanceKeyringLogin": {"copilot": true}` hands that one agent's secret into its sandbox as an env var or a 0600 file
  (read on the host only, masked anywhere it could be printed, wiped when the job ends), or `"constanceKeyringAgents": ["copilot"]`
  lets it reach the keyring through a filtered bus proxy, which means it can read every secret in your keyring. An agent that
  can't be sandboxed is never launched. Without `bwrap`, none are.
- **Handoffs:** each agent starts headless in the project folder with the same skip-permissions flag as Start. The prompt starts with a
  folder check, tells it to run `git status` first and commit only its own changes, lists the only files it may edit (two jobs never
  share files), and ends with a done file (`.constance/done-<job>.json`, kept out of git) holding a summary and the commit.
- **Review:** finished jobs are reviewed one at a time in the order they finished; she reads the diff, runs the tests and the build,
  checks a job against an earlier one that changed the same files, and fixes it or sends it back. A routine self-merged job first goes
  to a free Devin for a quick read-only review: a clean pass accepts it, and anything risky or unclear comes to her instead.
- **Final reports:** `constance.mjs report [ID]` reprints a goal's saved final report. The report is saved to a file in the state
  directory as soon as it is built, and the panel's **Show report** uses it.
- **Her own limits:** she compares how much of her session and weekly limit is used with how much of each window has gone. Spending
  faster than the time allows (or past 70%), she keeps only planning and review and delegates the rest; at 90% she pauses and picks the
  goal back up after the reset, so she never runs out.
- **Stop** halts her and every job at once. The screen lists every agent and what it is working on, and the **log** shows each task she
  handed out, to whom, and what came back. Her job file (`constance/jobs.json` in the state folder) lets her pick up where she left off
  after a shell restart.
- **Goal checklist:** a goal's checklist item is ticked only when she runs `C check N --note "..."` after checking the whole item
  in the code; a merged job never ticks one, because one job is often just part of it.
- **Practice mode** (off by default, switch beside the Give button): she still plans the goal, picks the agents and writes every
  handoff prompt — the log shows which agent she'd pick, why, and the full prompt — but she launches nothing and changes no files.
  It is a dry run for trying a goal before trusting it.
- **Model fallback:** if Opus isn't allowed on your Claude plan, she uses the best model that is (Sonnet, then Haiku) and says so in
  her log instead of failing.
- **Multiple accounts:** when an agent has more than one Omarchy account, she judges each account's limits as its own source of free
  capacity, picks the one with the most room, and pins the handoff to it — the agent list and her log name it, like "Claude (Work)".
- **Auto-land:** a finished copy whose guard check is clean and whose changes stay inside the files it was allowed lands itself once
  the tests its diff can reach pass, instead of waiting on a review of every job. This is the real landing path now: `runSelfMerge`
  in `bin/constance-landing.mjs` calls `runLanding` in `bin/constance-autolandrun.mjs` — the guard and file-list checks gate it, the
  affected tests run sandboxed outside the merge lock, then the branch rebases and merges `--no-ff` under it. On by default; set
  `"constanceAutoLand": false` in `settings.json` to keep the older self-merge (which still needs the project's own test command),
  or `"constanceSelfMerge": false` to turn self-merging off entirely. A background watchdog runs the project's
  whole suite every 10 landings (`constance.mjs fullsuite`, spawned detached from the sweep and never under the merge lock) and
  reverts the merge that broke it.
- **Parallel Constances:** up to three Constances — A, B and C — can run side by side on one install. Each is launched with
  `CONSTANCE_INSTANCE=A|B|C` and keeps its own history in its own state folder (`constance-ctx.mjs`). B and C mint job numbers,
  branches and worktrees through one shared counter with an instance prefix, so they never collide with A or each other
  (`constance-instances.mjs`, wired in `constance-handouts.mjs`); A keeps its own numbering. Copy slots are counted across all
  three per project — a sibling's live copies come out of the same per-agent limit, read read-only from its `jobs.json`, and when
  a sibling state folder exists the count-and-launch decision runs under a shared lock (`copySlotsEverywhere`/`withPoolLock` in
  `constance-handouts.mjs`). Near the shared Claude Session limit, B and C stop planning earlier than A (75% and 80% vs 90%),
  and a plan step waits when the next free Devin slot belongs to a sibling (`poolPlanGate` in `constance-driverloop.mjs`).
  Two instances never work one repo folder at once — a project-folder job claims its repo first (`claimRepo` in
  `constance-handouts.mjs`). The panel's overview lists one row per instance above the goal box and its switcher arrows between
  them; every Constance command the panel runs carries `CONSTANCE_INSTANCE`. The pool file is
  now only a lock target: the earlier session acquire/release and memory gate are gone, and
  `constance-pool.mjs` keeps just the planning decisions (`nextInstance`/`planningAllowed`,
  used by `poolPlanGate` in `constance-driverloop.mjs`); the 10-session cap lives in
  `copySlotsEverywhere`/`claimCopy` under the shared lock. `add-instance` provisions a missing
  B or C state dir without a terminal, but launching still goes through `CONSTANCE_INSTANCE` —
  there is no separate launcher.
- **Copy limits:** `constanceMaxCopies` caps how many copies any agent runs at once, and `constanceMaxCopiesByAgent` caps a single
  agent — Devin's ceiling is up to 20, shared with the other Constances.
- **Devin slots:** while a goal runs she meters how full her Devin slots stay and names the main reason the empty ones sit idle.
  All Constance instances share Devin's up-to-20 running sessions (job 535). Each status beat writes one sample to `metric.jsonl` —
  the slots-filled % and the idle causes — so the day's metric is there to read.
- **Ready queue:** a queued task that doesn't name an agent goes to the first copy agent with a free slot, so it doesn't wait
  for a particular agent to finish. A task that has to wait — its files are busy, or its agent has no free slot — says why in
  her log, once per reason, not on every sweep.
- **Stuck warnings:** a running job is flagged only when it is both quiet and slower than that agent's own usual time — the
  limits come from its job history (p90 durations and quiet gaps, Devin's quiet floor is 45 minutes) — or its process is gone
  with no done file. A job flagged stuck that finishes by itself anyway is recorded as a false alarm, and the count lands in
  the goal's productivity record.
- **Productivity log:** each finished goal writes `productivity-<goal>.json` in her state dir — jobs, duration, tokens, Devin
  slots-filled %, stuck flags and false alarms, every number real or "not available". The **Copy productivity report** button
  turns a goal into one plain-text page (that goal against the last five) you can paste to Claude.

Dark and light:

![Constance in a dark theme](docs/constance-dark.png)
![Constance in a light theme](docs/constance-light.png)

A background loop that works without a goal is planned for later.

### Constance's helper modules

Her work is split into small helpers (`bin/constance-*.mjs`), each with its own test:

- **Model router** (`constance-route`): picks Opus, Sonnet or Haiku for each of her own steps — judgment calls always Opus, the recap
  always Haiku, the rest follow the Milk Opus slider — and tallies where her session tokens went.
- **Autosplit** (`constance-autosplit`): turns a goal into ready-to-delegate jobs, one per checklist item with a file list that never
  overlaps, padding with deeper-test jobs when a goal yields too few.
- **Repo brief** (`constance-brief`): a cached short summary of a project — layout, how to test, the rules, files never to touch — so a
  worker's prompt carries just enough context.
- **Batch review** (`constance-batchreview`): groups merged jobs into batches of five for one review pass instead of one diff at a time.
  A routine job gets a read-only first review from a free Devin first — a clean pass accepts it, anything else lands in her batch.
- **Spec templates** (`constance-specs`): fills job-spec skeletons (feature, test, bugfix, refactor, docs) that always end in a
  "Done when:" line.
- **Backlog refill** (`constance-refill`): turns open backlog items into queued tasks when the ready queue runs low and free slots
  exist.
- **Auto-retry** (`constance-retry`): a job that failed on its own gets one automatic redo carrying the tail of its error output, still
  bound by the second-try rule.
- **Progress ping** (`constance-progress`): one line on what the free workers burned, what that buys per 1% of her session (target 10M free-agent tokens per 1%, the single `TARGET_PER_PCT` constant in `bin/constance-leverage.mjs`), and how
  many copies are running, plus a throttled desktop notification.
- **Ratio report** (`constance-ratio-report`): after a goal, one honest look at free-agent tokens per point of her session spent, Opus
  routing, slot idleness and top fixes.
- **Resume plan** (`constance-resume`): decides whether a goal paused by Claude's own limit resumes after the stated reset, and keeps a
  ledger of the times she had to ask the owner.

All of these are wired into her loop, not just tested: the ready queue refills itself from the project's open backlog when it runs
low, a copy that failed on its own gets one automatic redo carrying the tail of its error output, self-merged jobs waiting for her
are reviewed in batches of five (`C batchreview --apply` confirms or reverts each from its verdict; routine jobs get a free Devin's
read-only first look first and a clean pass accepts them outright), and a finished goal writes its
ratio report into her history. `C split` and `C spec` turn a goal or a task into handoff-ready pieces, and `C route STEP` names the
model her own step runs on.

The Lead Chef's leverage target is one number everywhere: **10M free-agent tokens per 1% of her session**, defined once as the
`TARGET_PER_PCT` constant in `bin/constance-leverage.mjs` and shared by `constance-meters.mjs`, `constance-progress.mjs` and
`constance-prodreport.mjs`. Each finished goal's tokens per 1% is recorded in outcomes and shown as a trend in the panel.

### The agent catalog

Beyond the eleven agents it reads directly, the plugin has a built-in catalog (`agents-catalog.json`) of CLI agents. An agent is
listed only if it is still maintained **and** has a working way to read usage or plan limits (an Omarchy usage record, or a
documented command or API); each entry says which (`maintained` and `reads`). Today that is Qwen Code, Mistral Vibe, DeepSeek
Harness and MiniMax Code (through Omarchy's usage records). Each records how
it reports usage (session and weekly, monthly credits, request count, bring your own key, free, or no usage data), which sets the note
on its tab, and its binaries, which is how an install is detected. Agents you don't have stay off the bar through **Hide agents that
aren't installed**, like every other tab. Entries that could not be fully verified are flagged `unsure` with the reason. Agents that
were researched and left out are listed with the reason under `dropped`: Gemini CLI (removed at your request), Aider (inactive),
OpenClaw and Hermes (personal assistants with no limits of their own: the provider quotas they pass on already show in those
providers' own tabs), Factory Droid (its analytics endpoint is Enterprise-only and reports consumption, never limits), Augment (documents no command or API
for remaining credits), and agents with nothing of their own to read (Goose, Crush, Pi, Oh My Pi, Plandex and others).

**What each tab can't read is said plainly.** OpenCode (no published limit for its free models), Kimi (not signed in) and Amp (its
`amp usage` gives a credit balance and dollar costs, which this panel never shows; only its 7-day token total is used) show a short "Can't read: ..." line while they have no meters.

### Freebuff and Kilo Code

Both get a Cook Meter tab, but read only local usage records: **Kilo Code** from its `kilo.db`
(tokens, requests and cost), **Freebuff** from its run-state credits and tokens. Plan limits and
reset windows are cloud-only for both, so neither gets meters — each says so in one calm line.
Both keep file logins, not the keyring, so neither needs `constanceKeyringAgents`.

For Constance, **Kilo Code is a free-only worker**: it runs `kilo run --auto -m kilo-auto/free`,
up to 2 copies, always the lowest-priority fallback — picked only when no other agent is
available — and a run that reports a paid model or any cost over 0 fails the job. **Freebuff is
never delegated to** — its CLI has no headless mode (interactive TUI
only), so its tab is shown but it can't take work, and its sponsor banners are stripped from the
text Constance reviews. The research behind both is in
[docs/agents-freebuff-kilo.md](docs/agents-freebuff-kilo.md).

### The handoff note

When a **session** meter reaches **90% or more**, the plugin offers to write `handoff/HANDOFF.md` in the active repo: what was being
worked on, what's done, what's next and any open problems, built from recent git commits, the working tree and the repo's
`CLAUDE.md` (nothing is invented: a part with no source says so, and emails and tokens are scrubbed). It also adds one line to
`AGENTS.md` (creating the file if needed) telling any agent to read the `handoff/` folder first.

**It asks first.** The first time, nothing is written: a card at the top of the panel (and a notification) asks **Allow**, **Not now**
or **Never**. This has its own fixed 90% rule, separate from the alert threshold, and it fires **once per usage window**: held at 100%
it still does not repeat, and it can only come back after that window resets. The active repo is the one the most recent Claude Code
session worked in, else the last folder picked in the folder picker. `handoff/` is added to the repo's local `.git/info/exclude`, so it stays
on your machine unless you choose to commit it. You can also switch it under **Alerts** in the settings.

### Tab order and the default agent

Drag a chip onto another to reorder the tabs; the order is saved and survives restarts. **Reset order** in the gear menu
restores Claude Code, Antigravity, Grok, Codex, then the rest. Agents new to the list go at the end. The **first tab is Omarchy's default agent**: when the first position changes the
plugin sets it, so the shortcut, the right-click on the robot and the header terminal button follow, and a small dot marks
the first chip. Only agents Omarchy supports as a default are used; an unsupported or uninstalled first tab is skipped. It
writes `~/.config/omarchy/defaults/agent` directly rather than running `omarchy default agent`, which would also launch
the agent in a terminal.

### Themes

The panel follows the active Omarchy theme live (switch themes and it changes with no restart): text, background and
borders come from the theme's popup colors and icons from its accent. The usage gradient and the
celebration colors switch to deeper variants on a light theme so they stay readable. The chrome is kept quiet so the usage bars stand
out: chip borders are soft and thin, the buttons are faint theme-colored tints, and the chips keep their usage
color (the point of a chip) at a lower volume.

### Week view, 30-day history and CSV export

The **Week** header button opens a summary of the current week across every agent: tokens per
agent, the busiest day and how many resets hit. Each tab's detail view also ends with a
**Last 30 days** bar chart of that agent's daily tokens. Under **DATA** in the gear settings,
**Export usage history (CSV)** writes the shared history to a CSV file (your Downloads folder
by default) and shows the path underneath the button.

## Known gap: banked limit resets can't be read

Some accounts hold banked "limit resets". The usage endpoint the Claude Code login can reach
answers that those resets aren't offered to that kind of client (`eligible: false`, reason
`surface`), so **a Claude Resets line will not appear for the Claude Code login**, even when
the claude.ai web app shows resets for the same account. Codex reports its resets, so its
Resets line shows when it has any. **This plugin never spends or triggers a reset**; there is
no reset button.

## Not tested yet

Honest gaps in this release — each is covered by tests with fakes, but none has run against
the real thing:

- **Keyring logins** (Copilot, Cursor, Antigravity): the per-agent handoff is proven with
  `secret-tool` faked and inside real bubblewrap in a scratch home, but no run has ever read a
  real desktop keyring.
- **Phone control on a real phone**: the approval flow and the path/email stripping are tested
  over plain HTTP on loopback, but the phone page itself has never been used through Tailscale
  Serve or an SSH tunnel from an actual phone.
- **The landing lock after a real crash**: the one-hour wait and the stale-lock takeover are
  tested with simulated locks, but neither has run after an actual crash.

## Requirements

- Omarchy with shell plugins (`omarchy plugin` works)
- `node` 18 or newer (it uses built-in `fetch`)
- `notify-send` for notifications, and `pw-play` (PipeWire), `paplay` or `ffplay` for the sound
- `secret-tool` (libsecret), only for Antigravity if its login is in the keyring
- `gh` (GitHub CLI), only for Copilot's usage numbers
- Omarchy's own `omarchy-agent-usage-*` collectors, used for Codex, Cursor, OpenCode, Kimi,
  and Devin token history

## Update

```
omarchy plugin update spaceman.agent-usage-tabs
omarchy-restart-shell
```

`constance.mjs release-check [--json]` is read-only: it reports commits ahead, work and live versions, live-folder changes that block
a fast-forward, and the safe install command, but never installs. When ready, the panel says **1.66.0 ready to install**.

Your settings, tab order and folder picks live in the state folder and survive updates.

## Install by hand

If you'd rather not use the one-liner:

1. Put the folder at `~/.config/omarchy/plugins/spaceman.agent-usage-tabs/`.
2. `omarchy plugin enable spaceman.agent-usage-tabs`
3. `omarchy-restart-shell` (so the shell compiles the QML; hot reload isn't reliable)
4. Click the robot icon. Middle-click cycles tabs. In the panel: Left/Right switch tabs,
   Space toggles the daily section, `r` refreshes, Esc closes.

## Settings

Everything on the gear is saved to the plugin's own `settings.json` (in
`~/.local/state/omarchy/agent-usage-tabs/`), which takes priority over `shell.json`. These
three are set only in the plugin's entry in `~/.config/omarchy/shell.json`:

```json
{
  "id": "spaceman.agent-usage-tabs",
  "tabOrder": "claude,antigravity,grok,codex",
  "refreshIntervalSec": 300,
  "notifyThreshold": 95
}
```

| Setting | Default | Meaning |
|---|---|---|
| `tabOrder` | every agent, in the default order | Comma-separated agent ids, in tab order. Ids you leave out are appended in default order. |
| `refreshIntervalSec` | 300 | How often data refreshes. Minimum 60. |
| `notifyThreshold` | 95 | Notify when a session or weekly limit passes this percent (once per window, and once more if the limit is hit). |

Gear settings, all on by default: `skipPermissions`, `hideUninstalledAgents`, `showUnusedModels`,
`resetAnimation`, `resetSound` (with `resetVolume`, 0-100, default 60), `autoOpenOnReset`,
`handoffNote`, `angryRobot`, and `hiddenAgents` (the tabs you hid), plus `tabOrder` (your saved order, set by dragging). They also work as keys in `shell.json`.

Agent ids: `claude`, `antigravity`, `grok`, `codex`, `copilot`, `cursor`, `opencode`,
`kimi`, `kiro`, `devin`, `amp`, plus the catalog agents (`qwen`, `vibe`, `dsh`,
`mcode`). Back up `shell.json` before editing it, and restart
the shell after changing a setting there.

Every `constance*` setting — what it does, its default and where it lives — is listed in
[docs/settings-reference.md](docs/settings-reference.md).

## Where the data comes from

`bin/collect.mjs` writes one file, `~/.local/state/omarchy/agent-usage-tabs/data.json`, and the
panel only reads it.

| Agent | Source |
|---|---|
| Claude Code | Anthropic's OAuth usage endpoint with your Claude Code login, plus tokens from your local transcripts (last 7 days). Cached 5 minutes because the endpoint rate-limits. |
| Grok | Grok's billing endpoints, with the Grok CLI login, plus the free per-model cap from Grok's log (`~/.grok/logs/unified.jsonl`): red at 100% when Grok reports the hit, otherwise estimated from the tokens it logs per call. |
| Antigravity | Google's quota endpoint, with the local `agy` login. |
| Copilot | GitHub's Copilot quota endpoint, with the token `gh auth token` prints. |
| Kiro | `kiro-cli chat --no-interactive "/usage"`. |
| Amp | `amp usage`, for sign-in state and the plan notes above. |
| Codex, Cursor, OpenCode, Kimi, Devin | Omarchy's `omarchy-agent-usage-<agent>` records. |

**Expired logins refresh themselves.** Grok's and Antigravity's tokens last hours. When one has
lapsed, the plugin runs that tool's own `models` command once in the background (headless,
at most once every 10 minutes) so the tool refreshes its own login. The plugin never writes
or refreshes a token itself.

## Models and `models.json`

Each tab's Models list is built live-data-first:

1. models the agent reported using (last 7 days for Claude and Antigravity, read from their own transcripts; all time for the others),
2. models the agent's own CLI says it can use, refreshed every 6 hours (`agy models`,
   `grok models`, `opencode models`, `devin models`, `kiro-cli chat --list-models`,
   `codex debug models`),
3. the entries in **`models.json`**, which you can edit by hand: known models, plan and
   free-tier notes, and announced removals.

If a CLI lists its models, any `models.json` entry missing from that list shows as
*unavailable*. Without a CLI list (Cursor, Copilot, Kimi, Amp, Claude), an entry is
unavailable only if you list the plan in its `unavailableOn`. Put `"removing": "2026-12-14"`
(or `"2026-12"`) on a model with an announced removal; it shows *removing Dec 14* until that day. Once the date has passed
while the model is still listed, no warning is shown: removal dates keep moving (Antigravity's went Nov 2, Nov 18, Nov 30), so the
agent's live list decides. Delete a model that is truly gone. Edits apply on the next refresh, and a malformed file is ignored.

## Privacy and safety

- Logins are read-only. The plugin **never writes, refreshes or stores tokens or credentials**:
  it reads them where the agent's own CLI already keeps them, uses each one only for that
  vendor's endpoint listed above, and keeps nothing itself.
- Nothing is sent anywhere else: no telemetry, no analytics. The one exception is the
  agyresets.com lookup above, made only when a surprise Antigravity reset is detected, with
  a plain request that carries nothing about you. Reset announcements come from
  [agyresets.com](https://agyresets.com/); please credit it if you reuse that data.
- Everything the plugin keeps is in `~/.local/state/omarchy/agent-usage-tabs/`, with two exceptions it is told to make: the
  handoff note (`handoff/` and one line in `AGENTS.md`, in the repo you are working in; off switch in the gear settings) and
  `~/.config/omarchy/defaults/agent`, which the default-agent link writes.
- The sounds (the cha-ching and the surprise jackpot) and the notification pictures (the
  cash-burst and the surprise lightning-burst) are self-made (see `sounds/make-*.py` and
  `notify/*.svg`) and released to the public domain.

### What runs where

- **Workers** run inside a bubblewrap sandbox. Strict (the default): the writable parts
  are the project folder (a copy works in its own git worktree), the agent's own
  login/config folders and a per-job `/tmp`. The home folder is an empty tmpfs with only
  the toolchains bound back read-only; all git data and `.constance/` are read-only
  (Constance commits a job's listed files on the host after the guard). There is no
  D-Bus, ssh-agent or display. The network stays on, because each worker must reach its
  own vendor's API. Extended (opt-in, `constanceSandboxLevels`) adds named read-only
  paths. Host (opt-in) drops the sandbox for one agent in one folder for at most 24
  hours, never for copies, and shows a red banner on the job card. Anything malformed
  or expired falls back to Strict.
- Every worker launches its CLI with its permission-bypass flag
  (`--dangerously-skip-permissions`, `bypassPermissions`,
  `--dangerously-bypass-approvals-and-sandbox`, `--allow-all`): the sandbox, not the
  flag, is the barrier.
- The environment inside the sandbox is an allowlist. Secret-looking names
  (`TOKEN`, `SECRET`, `PASSW`, `API_KEY`, `CREDENTIAL`, `COOKIE`, `PRIVATE`) and the
  bus, ssh-agent, Wayland and display variables never cross in.
- **Claude as a worker** is off by default: it needs Settings `constanceClaudeWorker`,
  and then runs sandboxed like the rest, its own `~/.claude` login folder writable.
- **Keyring and login-file agents:**

  | Agent | Where its login lives | What a sandboxed worker gets | Short-lived login file? |
  | --- | --- | --- | --- |
  | Codex | `~/.codex` (`auth.json`) | only its own folder is bound; `config.toml` read-only | no keyring |
  | Grok | `~/.grok` | only its own folder is bound | no keyring |
  | Copilot | desktop keyring (service `copilot-cli`) | `constanceKeyringLogin` hands `COPILOT_GITHUB_TOKEN` in as an env var; without it, `constanceKeyringAgents` opens the bus proxy (the whole keyring) | yes, env |
  | Cursor | keyring (service `cursor-credentials`) + `~/.cursor` | `constanceKeyringLogin` hands `CURSOR_AUTH_TOKEN` in as an env var; without it, `constanceKeyringAgents` opens the bus proxy | yes, env |
  | Antigravity | keyring (service `gemini`) | `constanceKeyringLogin` writes a 0600 file bound read-only at `~/.gemini/antigravity-cli/antigravity-oauth-token`; without it, `constanceKeyringAgents` opens the bus proxy | yes, file |

  The per-agent handoff (`constanceKeyringLogin`, off by default per agent) is the safer route: the host reads only that
  agent's secret and the value is masked anywhere it could be printed. The whole-keyring `constanceKeyringAgents` opt-in stays
  as the fallback and still means the agent can read every secret in your keyring. Neither has run against a real keyring yet —
  see *Not tested yet*.
- **The lead** (her brain) runs on the host, not sandboxed, because it writes her state
  and launches the workers' sandboxes. A non-Claude lead needs your opt-ins first —
  `constanceBrainUnsandboxed` for grok, codex and copilot, `constanceKeyringAgents`
  for antigravity and copilot (copilot needs both). Without them the lead stays
  Claude Code. How each lead runs:

  | Lead | How it runs |
  | --- | --- |
  | Claude | Claude Code with permission prompts off (her own CLI) |
  | Copilot | narrow `--allow-tool`/`--deny-tool` rules for the lead only (node, git, file writes; git push and rm denied); as a worker Copilot runs `--allow-all --no-ask-user` inside the sandbox |
  | Codex | fresh runs use `--dangerously-bypass-approvals-and-sandbox`; resume runs (`codex exec resume`) carry no bypass flag |
  | Grok | `bypassPermissions` (its `--allow`, `--deny`, `--permission-mode` and `--sandbox` flags are documented in `grok --help`, but the lead still runs on the host with permissions bypassed) |
  | Antigravity | `--dangerously-skip-permissions` |

- A **Host** run is logged (kind `host`), and the no-push / no-spend / no-home-writes
  promises can no longer be enforced: the agent has your full session. Its done file
  goes in the job's temp folder on the real `/tmp`, never in the project.
- **Done files** are written in the job's own sandbox `/tmp`, never inside the project.

## Report a problem

Something broken or looking wrong? Please open an issue:
**https://github.com/SpacemanProducts/spaceman-agent-usage-tabs/issues**

A tab that couldn't read its data shows "Data looks wrong"; the details are in
`~/.local/state/omarchy/agent-usage-tabs/collector.log`. Please include that and the version
number (shown at the bottom of the gear settings). See [CHANGELOG.md](CHANGELOG.md) for what
changed in each version.

## Troubleshooting

- **Icon missing from the bar:** it hides when no agent is installed. Run
  `node ~/.config/omarchy/plugins/spaceman.agent-usage-tabs/bin/collect.mjs` and check for errors.
- **Changes not showing:** run `omarchy-restart-shell`.
- **QML errors:** `qs log -i <instance>` and look for `agent-usage`.
- **Claude shows "Rate limited":** it is showing the last known limits; wait a few minutes.

## Tests

```
for t in bin/*.test.mjs; do node "$t"; done
```

A GitHub Action (`.github/workflows/tests.yml`) runs them on every push and pull request. One check compares agent names with Omarchy's own
`omarchy-default-agent`, which only exists on an Omarchy machine, so it skips itself elsewhere (or with `SKIP_OMARCHY=1`).

## Uninstall

```
omarchy plugin disable spaceman.agent-usage-tabs
omarchy plugin remove spaceman.agent-usage-tabs --yes
rm -r ~/.local/state/omarchy/agent-usage-tabs
```

That removes the plugin folder and its state folder (usage data, settings, Constance's
jobs and log). It leaves nothing else behind: the handoff note it may have written stays in
your repo unless you delete it. Per-project `.constance/` folders and the worktrees Constance
made in your projects also stay — `C uninstall` removes them.

## Support

Cook Meter is free. If it saves you from hitting a wall mid-flow, you can say thanks on
[Ko-fi](https://ko-fi.com/spacemanproducts). No pressure — it pays for the sounds.

## License

[MIT](LICENSE)
