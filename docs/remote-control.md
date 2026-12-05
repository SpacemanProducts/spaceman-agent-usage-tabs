# Phone control — owner's guide

Check Constance and add goals from your phone, without opening the laptop to
the internet. The control server is `bin/constance-phone.mjs`. It is **off by
default**; you turn it on, pick how the phone reaches it, and keep the bearer
token secret.

What the phone can do, and only this:

- **view status** — the same phone-safe summary as `C remote` (goal, checklist
  ticks, job counts, Session/Weekly %, practice flag), every string stripped of
  paths and emails. `/api/status` also returns `attention: {needsOwner, waitingApproval}`;
  the phone page shows those as an alert banner at the top, and stays read-only
  for approval — approving still happens on the laptop.
- **view the goal queue** — the queue is shown read-only. A phone-added goal
  waiting for the owner's laptop approval is labeled `waiting-owner`; an
  ordinary queued goal is labeled `pending`. The page has no controls for
  approving, removing, reordering or starting a queued goal;
- **add a goal** — becomes a queued goal marked `needsApproval`, exactly as if
  typed at the keyboard *except* it never starts by itself: it waits until you
  approve it on the laptop (see "Approving a phone goal" below). Practice mode,
  pacing, limits and `needsOwner()` still decide once it runs;
- **pause** the goal queue;
- **resume** the goal queue.

The server listens on `127.0.0.1:8765` **only** (loopback, never `0.0.0.0`),
speaks plain HTTP, and requires a bearer token. Nothing else on the laptop can
reach it except through a channel you set up below. The plugin **installs
nothing and creates no accounts** — every account and package in this guide is
one you make or install yourself.

### Request and goal safety

The bootstrap `/` page is open, but every API request is checked. The `Host`
header must be `127.0.0.1` or `localhost` with no port or with the server's
actual port. Exact `*.ts.net` names may also be allowed; setup and the
`CONSTANCE_PHONE_HOSTS` override are described in §4. Other names, a wrong
port, or a missing Host header are refused. These checks run before routes:
an unknown host gets `403`.

Protected requests need a bearer token. A request with no `Authorization`
header does not count toward lockout. After **5 bad bearer tokens within
60 seconds**, the server blocks every protected request for **60 seconds** and
returns `429`; requests with no authorization are still `401` during that
block. The counter is per running server instance, not stored on disk.

POST bodies are limited to **16 KB** (`16 * 1024` bytes). A larger body gets
`413 body too large`. A supplied `Content-Type` must contain
`application/json`; another type gets `415 JSON only`. An empty body or invalid
JSON gets `400 invalid JSON` (the server's fixed malformed-body response), and
goal text must contain 1–4000 characters.

A goal folder must be an existing absolute directory strictly underneath the
home directory. The path is resolved and checked for `..` traversal and
symlinks: a symlink resolving outside home or into a hidden/secret folder is
refused. Hidden segments (a segment beginning with `.`) and the exact names
`secrets`, `credentials`, `.ssh`, and `.gnupg` are not allowed. Ordinary names
with dots or `..` text are allowed when they actually stay under home.

### Approving a phone goal

A goal added from the phone runs `constance.mjs goals add --goal TEXT --dir DIR
--source phone`. The `--source phone` flag stores the goal with
`needsApproval: true` in the goal queue. Such a goal **never starts by
itself** — not when it is the only queued goal, not when the driver takes the
next goal after one finishes, not on `goals resume`, and not in practice mode.
It just sits in the queue.

To let it run, approve it on the laptop:

```sh
node bin/constance.mjs goals            # list the queue; a waiting goal shows
                                        # "waiting for your approval on the laptop"
node bin/constance.mjs goals approve ID # clear needsApproval (ID from the list)
```

After approval it is an ordinary queued goal: `goals next` starts it now when
nothing is running, `goals resume` starts it when the queue was held, and
otherwise it starts by itself when the goal before it ends well. The same
approval step applies to a goal added while the laptop was asleep (§6) — sleep
delays the approval, it does not skip it.

> Off switch: leave `constancePhone` out of `settings.json` (or set it to
> anything but `true`). The default is off; a missing or unreadable
> `settings.json` means off, the same rule as `constancePractice`.

---

## 1. Options compared (all free)

| Option | What it needs | Reaches the server from | Public internet? | Verdict |
| --- | --- | --- | --- | --- |
| **Tailscale Serve** | a free Tailscale account (Personal plan) + the `tailscale` package on laptop and phone | your tailnet only, over HTTPS | No — tailnet-only | **Safest default** |
| **SSH local port forward** | `openssh` on the laptop, Termux + OpenSSH on the phone, on the same Wi-Fi | your LAN only | No | **No-account fallback** |
| Plain LAN binding | change the server to bind `0.0.0.0` | anyone on the Wi-Fi | No, but the whole LAN | **Rejected** |
| Public tunnel (ngrok, Cloudflare quick tunnel, …) | a third-party relay | the public internet | **Yes** | **Rejected** |

**Pick Tailscale Serve as the default.** It is the only option that gives you
HTTPS in transit, works off the LAN (mobile data, a friend's Wi-Fi), and is
still not reachable by anyone outside your tailnet. The cost is one free
account you create once.

**Pick SSH as the no-account fallback.** If you will not make a Tailscale
account, a local port forward over SSH keeps everything on your own LAN with no
third party and no account — the trade-off is that it only works when the phone
and laptop are on the same network, and you manage an SSH key on the phone.

**Why the other two are rejected:**

- *Plain LAN binding* removes the only thing keeping the server private. Anyone
  on the same Wi-Fi (a cafe, a guest, a compromised device) could reach the page
  and, with the token, pause your queue or add goals. The loopback bind is the
  whole safety model; do not change it.
- *Public tunnels* put a relay on the open internet in front of the server.
  Even with the token, exposing an HTTP control surface to the whole world is a
  far larger target than a tailnet or a LAN, and the quick-tunnel URLs are
  guessable/discoverable. Not worth it for a phone remote.

**Never use `tailscale funnel`.** Funnel publishes a service to the *public*
internet. This guide uses `tailscale serve` only, which stays inside your
tailnet. If you ever see `funnel` in a command, stop — that is the public one.

---

## 2. Setup

Everything here is on **your** machine and **your** phone. The plugin runs none
of it. Commands marked *(unverified)* were not run while writing this guide —
check them against your machine's current Arch/Omarchy state before relying on
them.

### 2a. Tailscale Serve (recommended)

**Laptop (Arch/Omarchy):**

```sh
# install (unverified — package name is 'tailscale' on Arch)
sudo pacman -S --needed tailscale
# enable and start the daemon (unverified)
sudo systemctl enable --now tailscaled
# bring the laptop onto your tailnet; this prints a login URL to open once (unverified)
sudo tailscale up
# let your user run `tailscale serve` without sudo — newer Tailscale refuses
# serve from a non-operator user, so this is needed once (unverified)
sudo tailscale set --operator=$USER
# publish the phone server, tailnet-only, over HTTPS on 443 (unverified)
tailscale serve --bg --https=443 http://127.0.0.1:8765
```

**Check it is tailnet-only (this is the important one):**

```sh
tailscale serve status        # (unverified)
```

You want to see the mapping `https://<laptop>.<tailnet>.ts.net` (or similar)
pointing at `http://127.0.0.1:8765`, and **no** `funnel` line. `serve status`
shows only what Tailscale is publishing inside the tailnet; if the only entry
is the `127.0.0.1:8765` mapping and there is no `funnel` entry, it is
tailnet-only. A `funnel` entry would mean it is public — remove it.

**Turn it off:**

```sh
tailscale serve --https=443 off     # (unverified) stops publishing, leaves Tailscale up
sudo tailscale down                 # (unverified) also leaves the tailnet entirely
```

**Phone side:** install the **Tailscale** app (App Store / Play Store / F-Droid),
sign in to the **same** account, and open the `https://<laptop>.<tailnet>.ts.net`
URL in the phone browser. The token page is served there.

### 2b. SSH local port forward (no account)

**Laptop (Arch/Omarchy):**

```sh
# install (unverified — package name is 'openssh' on Arch)
sudo pacman -S --needed openssh
# enable and start the SSH daemon (unverified — service name is 'sshd')
sudo systemctl enable --now sshd
```

Make sure the laptop's firewall (if any) allows SSH on the LAN, and that you can
`ssh user@laptop` from another machine on the same Wi-Fi before trying from the
phone. Keep the laptop on a trusted network — this option is LAN-only by design.

**Phone side (Termux):**

```sh
pkg install openssh            # (unverified) in Termux
ssh -N -L 8765:127.0.0.1:8765 user@laptop   # (unverified) user = your laptop login
```

Leave that `ssh` command running in Termux, then open
`http://127.0.0.1:8765` in the phone browser. The `-N` means "no shell, forward
only"; `-L 8765:127.0.0.1:8765` forwards the phone's `127.0.0.1:8765` to the
laptop's loopback server. Nothing is exposed beyond the SSH login you already
trust.

**Turn it off:** close the Termux `ssh` session (Ctrl-C or just close Termux).
On the laptop, `sudo systemctl disable --now sshd` *(unverified)* stops the
daemon if you want it off between uses.

---

## 3. The token

The server requires a bearer token. Get it with:

```sh
node bin/constance-phone.mjs token
```

It prints the token and keeps it in the state dir's `phone-token` file
(`~/.local/state/omarchy/agent-usage-tabs/constance/phone-token` by default —
the exact path is whatever `stateDir()` resolves to, so `$XDG_STATE_HOME`
changes it). The file is created `0600` (owner read/write
only). Enter the token in the phone page when it asks; it is sent as a bearer
token on every request.

**Rotate it:** delete the file.

```sh
rm ~/.local/state/omarchy/agent-usage-tabs/constance/phone-token   # (unverified path)
```

Deleting or editing the token file changes the accepted token on the next
request. Editing the file to a new `0600` value revokes the old value
immediately and accepts the new value. Deleting the file revokes the old value:
the next request recreates `phone-token` with a fresh random value and rejects
that request, while the recreated value works for later requests. A token file
whose mode is not exactly `0600` is not accepted. If the file is removed while
the server is already running, the same re-read/recreate behavior applies; the
old token never remains valid from the server's in-memory startup copy.
Rotate any time you suspect the token leaked, and after lending the phone to
someone.

---

## 4. Turn it on

The server does not start with the plugin — you run it yourself. From the
plugin folder (the repo checkout, or the installed copy under
`~/.config/omarchy/plugins/`):

**1. Enable the feature.** Set `"constancePhone": true` in the settings file
the server actually reads —
`~/.local/state/omarchy/agent-usage-tabs/settings.json`
(`<XDG_STATE_HOME>/omarchy/agent-usage-tabs/settings.json` if you set
`XDG_STATE_HOME`; `bin/constance-phone.mjs` reads
`path.dirname(stateDir())/settings.json`, and `stateDir()` is
`<state>/omarchy/agent-usage-tabs/constance`).

**2. Start the server:**

```sh
node bin/constance-phone.mjs serve
```

It prints `phone control on 127.0.0.1:8765` and stays in the foreground —
leave it running (a terminal tab, tmux, or the unit below). If
`constancePhone` is not `true` it prints `phone control is off …` and exits.

**Tailscale Serve changes the Host header.** Through Serve the request
arrives with `Host: <laptop>.<tailnet>.ts.net`, not `127.0.0.1`, and the
server refuses unknown hosts (that check is what stops DNS-rebinding pages).
List your tailnet name once, as an exact `*.ts.net` hostname — no port, no
wildcards:

```sh
node bin/settings-set.mjs constancePhoneHosts <laptop>.<tailnet>.ts.net
# several names: comma-separated
node bin/settings-set.mjs constancePhoneHosts desk.tail123.ts.net,laptop.tail123.ts.net
```

The `CONSTANCE_PHONE_HOSTS` env var (same comma-separated form) overrides the
setting entirely when set — handy for a one-off serve on a different name.
The server reads either **once at startup**, so restart `serve` after
changing them. The SSH-tunnel path in §2b keeps `Host: 127.0.0.1` and needs
nothing here; every other hostname stays refused.

**3. Get the token** (any time, in another shell):

```sh
node bin/constance-phone.mjs token
```

**4. Point the phone at it** using one of the channels in §2 (Tailscale Serve
or the SSH forward).

### Run it without a terminal tab (optional)

To start the server at login and restart it on failure, copy the supplied unit
from the plugin folder. It assumes the installed plugin is at
`~/.config/omarchy/plugins/spaceman.agent-usage-tabs`; edit `WorkingDirectory`
in the unit first if yours is elsewhere.

```sh
mkdir -p ~/.config/systemd/user
cp systemd/constance-phone.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now constance-phone.service
```

See its logs with `journalctl --user -u constance-phone` (add `-f` to follow
them). To stop and remove the unit:

```sh
systemctl --user disable --now constance-phone.service
rm ~/.config/systemd/user/constance-phone.service
systemctl --user daemon-reload
```

---

## 5. Turn it off

Stop whatever is serving, then remove the switch and the channel:

```sh
# if you run it by hand: Ctrl-C the `serve` process (or kill it)

# if you installed the unit:
systemctl --user disable --now constance-phone   # (unverified)
rm ~/.config/systemd/user/constance-phone.service
systemctl --user daemon-reload                   # (unverified)

# turn the feature off: set "constancePhone": false (or delete the key) in
# ~/.local/state/omarchy/agent-usage-tabs/settings.json

# if you used Tailscale Serve, stop publishing (leaves Tailscale itself up):
tailscale serve --https=443 off                  # (unverified)
```

After this the server is gone, the setting is off, and nothing is published
to the tailnet. The `phone-token` file can stay — it is inert without the
server — or delete it to be thorough.

---

## 6. When the laptop is asleep

The server runs on the laptop, so when the laptop sleeps the whole chain —
the `serve` process, the Tailscale daemon and the SSH daemon — **stops
answering**. The phone page times out; nothing is queued or buffered on the
phone side, and no goal typed while it is down is lost silently — the page
simply reports the connection failure and you retry when the laptop is awake.

- **Goals added before sleep** stay in the goal queue on the laptop — marked
  `needsApproval`, so they still wait for your `goals approve` on the laptop
  before they can run when the machine wakes.
- **A goal running at sleep** pauses with the machine and continues on wake;
  Constance's state (jobs.json, the driver heartbeat) is on disk, so a running
  goal is resumed, not restarted.
- **Pause/resume from the phone** only take effect while the server is
  reachable; a pause issued just before sleep is already recorded and holds on
  wake.

In short: sleep is a network outage, not a data loss. The queue is durable.

---

## 7. What it can never do

The phone surface is deliberately tiny. It **cannot**:

- run shell commands, edit files, or read prompts/reports/log text (status is
  the sanitized summary only);
- trigger a reset, spend a banked reset, or change any agent's login/credentials;
- change settings, the sandbox, the guardrails, the merge lock, or pacing
  thresholds;
- start a goal outside the normal queue rules — a phone-added goal queues like
  a keyboard goal but carries `needsApproval`, so it cannot start until you run
  `goals approve ID` on the laptop; practice mode / limits / `needsOwner()`
  still apply after that;
- reach anything but `127.0.0.1:8765`, and only with the bearer token;
- work while the laptop is asleep (see §6).

If a task ever needs more than "view status, add goal, pause, resume", it does
not belong on the phone — do it at the keyboard.