# Setup guide

First install of Cook Meter (`spaceman.agent-usage-tabs`, home of Constance) on
a new Omarchy machine. For a principal engineer. Commands below are the ones
the repo documents; anything I could not confirm is marked `(check)`.

## 1. Requirements

Required:

- Omarchy with shell plugins (`omarchy plugin` works).
- `node` 18 or newer.
- `git`.

Optional, each unlocks one feature (from `bin/install-check.mjs`):

- `bwrap` (bubblewrap): Constance's sandbox. Without it she launches no agents.
- `xdg-dbus-proxy`: Constance's sandbox for keyring-login agents
  (Copilot, Cursor, Antigravity) when you allow them.
- `notify-send`: desktop notifications (alerts and celebrations).
- `pw-play`, `paplay` or `ffplay`: the reset sound.
- `secret-tool`: Antigravity's login when it lives in the keyring.
- `gh` (GitHub CLI) plus `gh auth login`: Copilot's usage numbers.

You can check all of this before installing:

```
node bin/install-check.mjs
```

It changes nothing and exits non-zero when a required check fails.

## 2. Install the plugin

One command:

```
omarchy plugin add https://github.com/SpacemanProducts/spaceman-agent-usage-tabs.git --enable
```

By hand, the same result:

```
git clone https://github.com/SpacemanProducts/spaceman-agent-usage-tabs.git ~/.config/omarchy/plugins/spaceman.agent-usage-tabs
omarchy plugin enable spaceman.agent-usage-tabs
omarchy-restart-shell
```

The plugin folder is `~/.config/omarchy/plugins/spaceman.agent-usage-tabs/`.
Restart the shell after every QML change; hot reload is unreliable.

## 3. The first-run card

On a new machine, before the first real job, Constance shows a setup card
(`PanelFirstRunCard.qml`, `bin/constance-firstrun.mjs`) asking for three
things at once:

- **Brain** — which agent's model she thinks with. Default is Claude Code
  (`constanceBrain`). Antigravity, Grok, Codex and Copilot are possible brains
  but need extra opt-ins in `settings.json` (`constanceKeyringAgents` and/or
  `constanceBrainUnsandboxed`, see below); the caption under the pickers says
  why a wanted brain is not running.
- **Plan** — one honest row per detected agent. A plan is only ever what the
  collector's `planDetect` reported; an agent whose plan can't be read shows
  "unknown", never a guess.
- **Sandbox level** — the level a fresh job would get, Strict unless a global
  `constanceSandboxLevels` entry says otherwise (see below).

A real (non-practice) job may only launch after you confirm the card —
`mayLaunchReal()` refuses with "First run: confirm brain, plan and sandbox on
the setup card first." until `constanceFirstRunDone` is `true`. Practice mode
is the one exception (nothing real launches there anyway).

Constance is the **C** button in the panel header. She only runs when you give
her a goal: type it in plain words, pick the project folder, press **Give it
to Constance**. The **Lead Chef intensity** slider (settings.json
`constanceMilk`, five steps from Max delegation to Max lead) sets how much
work she keeps versus hands to free agents.

## 4. Sign in to the five agents

A tab appears for every agent CLI found on PATH. A gray tab always says why in
one line. Sign-in commands, checked against each CLI's `--help`
(2026-11-29) and `bin/constance-doctor.mjs`'s fixes:

| Agent | Sign in with | Verify |
|---|---|---|
| Claude Code | `claude auth login` (or run `claude` and `/login` inside it) | Tab shows Session and Weekly meters |
| Codex | `codex login` | Tab shows limits |
| Grok | `grok login` (`--device-auth` for headless, `--oauth` for browser) | Tab shows limits |
| Antigravity | run `agy` once and finish the sign-in it opens in the browser (it has no `login` subcommand) | Tab shows limits |
| Copilot | `copilot login` (`gh auth login` too, for the usage numbers) | Tab shows meters |

Devin and Kilo Code are also Constance's preferred free workers, if you want
them: `devin auth login` and `kilo auth login`. Kilo runs free-only
(`kilo-auto/free`); a run that reports a paid model or any cost fails the job.
Freebuff has a tab too but is never delegated to — its CLI has no headless
mode.

Verify each sign-in the same way: open the panel, wait for a refresh, and the
tab shows real meters instead of a gray "Not signed in" line. You can also run
the collector directly:

```
node ~/.config/omarchy/plugins/spaceman.agent-usage-tabs/bin/collect.mjs
```

## 5. Run `constance doctor`

After signing in, check the whole setup in one pass:

```
node bin/constance.mjs doctor          # plain-words report
node bin/constance.mjs doctor --json   # same rows as JSON
```

It is read-only and offline: it stats PATH, runs `<bin> --version` under a
5 s cap, and reads the `data.json`/`settings.json` records already on disk —
nothing is collected fresh and no credential file is opened. The report is
always run through `redact()`, so it is safe to paste anywhere.

One row per agent (Claude Code, Codex, Grok, Antigravity, Copilot, Devin,
Kilo Code), each with these checks:

- **installed** — the CLI's binary is on PATH; the fix is its install command.
- **version** — `<bin> --version` answered; grey when the CLI can't report one.
- **signed in** — the agent's own credential check passed; the fix is its
  login command from the table above.
- **last Claude sign-in renewal** — Claude's `loginRenew` probe reports the most
  recent renewal attempt and when it happened, or says when none was recorded.
- **limits readable** — the collector can read this agent's plan meters;
  the fix is to fix the sign-in above and re-run the collector.
- **plan** — the detected plan name, or grey "unknown" when nothing reported
  one. It never guesses a plan.
- **models** — how many models the agent's own list reported; grey at zero
  or when unknown.
- **sandbox ready** — the agent can run inside Constance's bubblewrap
  sandbox. Fails with a fix when `bwrap` is missing, or when a keyring-login
  agent needs `constanceKeyringAgents` (and `xdg-dbus-proxy`) first.

Each check is ` ok `, `FAIL` or ` ? ` (grey — couldn't tell, and `detail`
always says why). Every non-ok check also carries a plain-words `reason` and
one `→ next step:` line (`fix:` still prints on a failure); the `--json` rows
carry the same as `reason`/`next` fields. Grey never fails a row; a row fails
only on a definitive failure. The same check is one click away in the panel:
Settings → CONSTANCE → **Check setup**.

## 6. Sandbox levels

Every worker always runs in bubblewrap (`bin/constance-sandbox.mjs`):
writable = the project, the agent's own config/login folders and a per-job
`/tmp`; git data and `.constance/` are read-only; network is on so each agent
can reach its own API; no D-Bus, ssh-agent or display. That is **Strict** —
the default for every agent and project, and what you get with no settings at
all.

`constanceSandboxLevels` in `settings.json` (`bin/constance-levels.mjs`)
relaxes it per agent and per project — an entry is
`{ agent, project, level, extraRead, network, setAt, expiresAt }`, where
`agent`/`project` are a concrete name/folder or `"*"`:

- **strict** — today's rules above.
- **extended** — the same sandbox plus named extra paths bound **read-only**
  (`extraRead`; never the home folder, `/`, or anything overlapping the
  project). `network: true` also turns the network on explicitly. With
  network on, the sandbox can no longer promise "no push" or "no spend" —
  `describe()` says so.
- **host** — no sandbox at all, for ONE agent and ONE project folder only.
  Must carry an `expiresAt` no more than 24 h after `setAt`, shows a red
  banner, and every use is logged. Until then the three promises ("no push",
  "no spend", "no home writes") cannot be kept at all.

Both relaxations are opt-in and never set for you; anything malformed or
expired falls back to Strict. Set them with
`node bin/constance.mjs levels set <agent> <project> <level> [--read PATH ...] [--hours N]`
(`levels show` lists the entries; the panel's `C levels` runs the same CLI),
or edit `settings.json` by hand — the gear's CONSTANCE section shows a
one-line summary. The panel has no per-entry editor yet.

## 7. The keyring opt-in

Keyring-login agents (Copilot, Cursor, Antigravity) keep their login in the
Linux keyring, which the sandbox normally cannot see. Two opt-ins in
`settings.json` let them run sandboxed:

- **`constanceKeyringLogin`** (the safer one, per agent, off by default): the
  host reads only that agent's secret and hands it into the sandbox as an env
  var (Copilot's `COPILOT_GITHUB_TOKEN`, Cursor's `CURSOR_AUTH_TOKEN`) or a
  0600 file bound read-only (Antigravity's
  `~/.gemini/antigravity-cli/antigravity-oauth-token`). The value is masked
  anywhere it could be printed, never goes on a command line, and the file is
  wiped when the job ends. Example:
  `"constanceKeyringLogin": {"copilot": true}`.
- **`constanceKeyringAgents`**: names agents that may reach the keyring
  through a filtered D-Bus proxy that passes `org.freedesktop.secrets` — and
  needs `xdg-dbus-proxy` installed.

Warning: the Linux keyring has no per-app rules, so an agent on the bus proxy
can read **every** secret in it, not just its own login — prefer
`constanceKeyringLogin` where it works. `constanceKeyringAgents` is also
required before `constanceBrain` can be `antigravity` or `copilot`. Grok and
Codex brains instead need `constanceBrainUnsandboxed` — they run her brain
steps on the host, outside bubblewrap, with no sandbox guarantees; without
the entry she silently stays on Claude Code.

Honest caveat: the per-agent handoff has only ever run with `secret-tool`
faked and inside a scratch home — never against a real keyring (see *Not
tested yet* below).

## 8. Practice mode

**Off by default.** Only a literal `"constancePractice": true` in
`settings.json` — or the Practice switch beside Start on the C screen —
turns it on. In practice she plans and logs every handoff prompt (with the
copy's real worktree and done file) but launches nothing and changes nothing;
a practice job is born finished. Missing or unreadable settings means OFF.

## 9. Phone control (optional, off by default)

`"constancePhone": true` in `settings.json` enables a tiny loopback-only
control server (`bin/constance-phone.mjs`, `127.0.0.1:8765`, bearer token in a
0600 file in the state dir) — the setting alone starts nothing; run
`node bin/constance-phone.mjs serve` yourself, or install the optional
systemd user unit (`systemd/constance-phone.service`, commands in
[docs/remote-control.md](docs/remote-control.md)). From the phone you can
view her status and the queued goals read-only, add a goal, and pause or
resume the queue — nothing else. A goal added from the phone waits for
approval on the laptop before it runs, and the status it shows strips paths
and emails first.

Reach it only through a channel you set up — Tailscale Serve (safest) or an
SSH local port forward; never bind it to the LAN or a public tunnel. Through
Serve the Host header is your `*.ts.net` name, so list it once with
`node bin/settings-set.mjs constancePhoneHosts <laptop>.<tailnet>.ts.net`
(exact names, comma-separated; the `CONSTANCE_PHONE_HOSTS` env var overrides
the setting), and run `sudo tailscale set --operator=$USER` once so
`tailscale serve` works without sudo. The full owner's guide, with the
options compared, is [docs/remote-control.md](docs/remote-control.md). Note:
the approval flow is tested over loopback HTTP but has never run on a real
phone (see *Not tested yet* below).

## 10. Where state lives

Everything the plugin keeps is in
`~/.local/state/omarchy/agent-usage-tabs/`:

- `data.json` — the usage snapshot the panel reads (written by
  `bin/collect.mjs`).
- `settings.json` — the gear settings and Constance switches.
- `collector.log` — details when a tab says "Data looks wrong".
- `constance/` state — jobs, log, scorecard, history (see `bin/constance-ctx.mjs`).

Code lives in the plugin folder
`~/.config/omarchy/plugins/spaceman.agent-usage-tabs/`.

Outside the state folder: Constance's copy worktrees under
`/var/tmp/constance-worktrees/`, per-project `<project>/.constance/`
(handoff, backlog, rules), a handoff note it may write (`handoff/` plus one
line in `AGENTS.md`, in the repo you work in), and
`~/.config/omarchy/defaults/agent` (the default-agent link).

## 11. Run the tests

Offline, with a fake home so nothing touches your real one:

```
cd ~/.config/omarchy/plugins/spaceman.agent-usage-tabs
for t in bin/*.test.mjs; do HOME=$(mktemp -d) node "$t"; done
```

One check (`omarchy-default-agent`) needs an Omarchy machine and skips itself
elsewhere, or with `SKIP_OMARCHY=1`. A GitHub Action runs the same suite on
every push.

## 12. Reset or uninstall

`bin/constance-uninstall.mjs` lists everything first and removes nothing
unless you pass `--yes`:

```
node bin/constance-uninstall.mjs --dry-run                 # what a reset would remove
node bin/constance-uninstall.mjs --scope uninstall --dry-run
node bin/constance-uninstall.mjs --scope uninstall --yes
```

Scope `reset` (default) clears Constance's job state and worktrees but keeps
lessons, scorecard, settings and meter data. Scope `uninstall` also removes
the plugin's state folder. It refuses while a job is live unless `--force`.
It never touches the plugin folder, your agents' own configs or backups.
Remove the plugin itself with:

```
omarchy plugin disable spaceman.agent-usage-tabs
omarchy plugin remove spaceman.agent-usage-tabs --yes
```

## Not tested yet

Three 1.62.0 pieces are covered by tests with fakes only, never the real thing:

- **Keyring logins** (Copilot, Cursor, Antigravity): the per-agent handoff has
  only run with `secret-tool` faked and in a scratch home — never against a
  real desktop keyring.
- **Phone control on a real phone**: approval and status redaction are tested
  on loopback HTTP; the phone page has never run through Tailscale Serve or
  an SSH tunnel on an actual phone.
- **The landing lock after a real crash**: the one-hour wait and stale-lock
  takeover are tested with simulated locks, not after a real crash.
