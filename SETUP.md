# Setup guide

First install of Cook Meter (`spaceman.agent-usage-tabs`) on a new Omarchy
machine. For a principal engineer. Commands below are the ones the repo
documents; anything I could not confirm is marked `(check)`.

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

## 3. Sign in to the agents

A tab appears for every agent CLI found on PATH. A gray tab always says why in
one line. Sign-in commands, from the README and `fixes.js`:

| Agent | Sign in with | Verify |
|---|---|---|
| Claude Code | `claude`, then `/login` inside it | Tab shows Session and Weekly meters |
| Codex | `codex login` | Tab shows limits |
| Grok | `grok login` (running `grok` also opens browser sign-in) | Tab shows limits |
| Antigravity | `agy` (first run opens the browser to sign in) | Tab shows limits |
| Copilot | `copilot`, then `/login`; `gh auth login` for the usage numbers | Tab shows meters |
| Devin | `devin auth login` | Tab shows limits and token history |
| Kilo Code | `kilo auth login` | Tab shows local usage (no plan meters — it says so) |

Devin and Kilo are the free workers Constance prefers. Kilo runs free-only
(`kilo-auto/free`); a run that reports a paid model or any cost fails the job.
Freebuff has a tab too but is never delegated to — its CLI has no headless
mode.

Verify each sign-in the same way: open the panel, wait for a refresh, and the
tab shows real meters instead of a gray "Not signed in" line. You can also run
the collector directly:

```
node ~/.config/omarchy/plugins/spaceman.agent-usage-tabs/bin/collect.mjs
```

## 4. The first Constance run

Constance is the **C** button in the panel header. She only runs when you give
her a goal.

- Type the goal in plain words, pick the project folder, press **Give it to
  Constance**.
- On the C screen, the **Brain** chips pick which agent's model she thinks
  with. Default is Claude Code. Antigravity, Grok, Codex and Copilot are
  possible brains but need extra opt-ins in `settings.json`
  (`constanceKeyringAgents` and/or `constanceBrainUnsandboxed`) — the caption
  under the chips says why a wanted brain is not running.
- The **Lead Chef intensity** slider (settings.json `constanceMilk`, five
  steps from Max delegation to Max lead) sets how much work she keeps versus
  hands to free agents.
- There is a welcome screen on first run with three tips and a **Got it**
  button.
- The sandbox is bubblewrap with fixed rules by default (Strict: writable =
  the project, the agent's own config/login folders and a per-job `/tmp`; git
  data and `.constance/` read-only; network on so each agent can reach its own
  API; no D-Bus, ssh-agent or display). Per agent and project
  levels live in settings.json `constanceSandboxLevels` (`bin/constance-levels.mjs`):
  Extended adds named read-only paths and/or network, Host drops the sandbox
  for one agent and one folder for at most 24 h. Both are opt-in and never set
  for you; anything malformed or expired falls back to Strict. `(check)` the
  panel has no control for levels yet.
- Keyring-login agents (Copilot, Cursor, Antigravity) need
  `constanceKeyringAgents` in settings.json. Warning: the Linux keyring has no
  per-app rules, so such an agent can read every secret in it.
- The lead (her brain) runs on the host, not in the sandbox; see README "What
  runs where" for how each lead is limited.
- **Practice mode is off by default**: only `"constancePractice": true` in
  settings.json (or the Practice switch beside Start) turns it on. In practice
  she plans and logs every handoff prompt but launches nothing.

## 5. Where state lives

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

## 6. Run the tests

Offline, with a fake home so nothing touches your real one:

```
cd ~/.config/omarchy/plugins/spaceman.agent-usage-tabs
for t in bin/*.test.mjs; do HOME=$(mktemp -d) node "$t"; done
```

One check (`omarchy-default-agent`) needs an Omarchy machine and skips itself
elsewhere, or with `SKIP_OMARCHY=1`. A GitHub Action runs the same suite on
every push.

## 7. Reset or uninstall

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
