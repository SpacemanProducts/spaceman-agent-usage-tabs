// Constance's sandbox: every worker she launches with its permission prompts off
// runs inside bubblewrap (bwrap). Inside, the agent can write to exactly three
// places: the job's project folder, its own config/login folders, and a fresh
// temp folder. The rest of the system is read-only, and the home folder starts
// EMPTY: only the toolchains an agent needs to run (mise, ~/.local/bin, git's
// config) come back, read-only. So ~/.ssh, ~/.config (outside the agent's own
// folder), Documents, ~/Projects outside this project, other agents' logins and
// Claude's own login are simply not there.
//
// Also cut off: the session bus and everything else under /run/user (no D-Bus,
// so no `systemd-run --user` escape and no keyring; no ssh-agent; no Wayland),
// and ALL of the project's git data (.git, or a worktree's pointer and the main
// repo's git dir) plus its .constance/ folder are read-only: an agent can't
// commit, move a ref, or plant a hook, commondir or config that host git later
// trusts. Constance commits the job's allowed files for it, on the host.
//
// An agent with no verified profile here is never launched with prompts off.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { assertProjectDir } from "./constance-projectdir.mjs";

// Per agent: the folders (relative to $HOME) it may write — its own config and
// login — checked live on 2026-11-24 by logging in and doing a tiny job sandboxed
// (CHANGELOG 1.42.0). `keyring: true` means its login lives in the desktop
// keyring (Secret Service over D-Bus): sandboxed, it can only sign in through a
// bus proxy that passes org.freedesktop.secrets alone. The Linux keyring has no
// per-app rules, so that proxy lets the agent read EVERY secret in it — it is
// off unless the owner names the agent in settings.json `constanceKeyringAgents`.
// `env` adds variables inside (Cursor only looks in the keyring when a display
// is named; the ":99" here points at nothing — no display socket is visible).
export const PROFILES = {
  // `ro` paths (relative to $HOME) are bound read-only on top of the agent's
  // writable folders: settings/hooks/config the agent may read but must not
  // rewrite. Never a credential file (.credentials.json, auth.json,
  // oauth_creds.json, credentials.toml) and never .claude.json itself.
  antigravity: { rw: [".gemini", ".config/antigravity"], ro: [".gemini/settings.json"], keyring: true },
  grok: { rw: [".grok"] },
  copilot: { rw: [".copilot", ".cache/copilot"], ro: [".copilot/mcp-config.json"], keyring: true },
  devin: { rw: [".config/devin", ".local/share/devin", ".cache/devin"], ro: [".config/devin/config.json", ".config/devin/herdr-agent-state.sh", ".local/share/devin/cli/_versions", ".local/share/devin/cli/plugins_cache"] },
  codex: { rw: [".codex", ".local/state/codex"], ro: [".codex/config.toml"] },
  cursor: { rw: [".cursor", ".config/cursor", ".local/share/cursor-agent", ".local/state/cursor", ".cache/cursor-compile-cache"], ro: [".cursor/mcp.json", ".cursor/hooks.json", ".local/share/cursor-agent/versions"], keyring: true, env: { DISPLAY: ":99" } },
  freebuff: { rw: [".config/manicode", ".freebuff"] },
  kilo: { rw: [".config/kilo", ".local/share/kilo", ".cache/kilo"], ro: [".config/kilo/kilo.jsonc"] },
  // Opus as a worker ("Give it to Opus", bin/constance-takeover.mjs): Claude Code's own
  // config/login folder, and its settings file, bound only when it already exists.
  claude: { rw: [".claude"], files: [".claude.json"], ro: [".claude/settings.json", ".claude/settings.local.json", ".claude/hooks", ".claude/skills", ".claude/plugins", ".claude/agents", ".claude/commands"] },
};

// Read-only toolchain and git identity, brought back into the empty home.
export const HOME_RO = [".local/bin", ".local/share/mise", ".config/mise", ".config/git", ".gitconfig", ".cargo/bin", ".bun/bin"];

// Own-property lookup only: names like "__proto__" or "constructor" must not
// resolve to inherited Object members and look like a profile.
const profile = (agent) => (Object.hasOwn(PROFILES, agent) ? PROFILES[agent] : undefined);

// The SANDBOX ACCESS switches in PanelSettings.qml, verbatim, so a skip
// reason can name the exact switch the owner has to flip: the safer per-job
// login (settings.json constanceKeyringLogin) first, then the whole-keyring
// opt-in (constanceKeyringAgents). Keep in sync with the QML model lists.
export const KEYRING_SWITCHES = {
  antigravity: { name: "Antigravity", safer: "Antigravity: pass only its own login into the sandbox", keyring: "Antigravity may use the desktop keyring" },
  copilot: { name: "Copilot", safer: "Copilot: pass only its own login into the sandbox", keyring: "Copilot may use the desktop keyring" },
  cursor: { name: "Cursor", safer: "Cursor: pass only its own login into the sandbox", keyring: "Cursor may use the desktop keyring" },
};

// Why an agent can't be sandboxed, or "" when it can. `keyringAgents` is the
// owner's list of agents allowed keyring access (settings.json). `login` is an
// optional prepared keyring login ({ env, files } — constance-keyring-login.mjs
// prepareLogin's result): with one, the keyring opt-in and the D-Bus proxy
// don't apply, because the secret arrives as env vars and read-only files and
// no bus is opened at all.
export function sandboxProblem(agent, keyringAgents = [], login = null) {
  const p = profile(agent);
  if (!p) return "no sandbox profile";
  const keyring = p.keyring && !login;
  if (keyring && !keyringAgents.includes(agent)) {
    const sw = KEYRING_SWITCHES[agent];
    return sw
      ? `its login is in the desktop keyring, which the sandbox keeps closed. Turn on "${sw.safer}" (safer) or "${sw.keyring}" in Settings > Sandbox access`
      : "its login is in the desktop keyring, which the sandbox keeps closed";
  }
  if (keyring && !hasProxy()) return "xdg-dbus-proxy is missing, so its keyring login can't be reached sandboxed";
  return "";
}

let proxyChecked = null;
function hasProxy() {
  if (proxyChecked === null) proxyChecked = spawnSync("sh", ["-c", "command -v xdg-dbus-proxy"], { stdio: "ignore" }).status === 0;
  return proxyChecked;
}

// The cache is keyed by bin: probing one path must not decide another's fate.
const bwrapChecked = new Map();
// bwrap must exist and be able to create a namespace here (some kernels forbid
// unprivileged user namespaces). Checked once per bin per process.
export function bwrapWorks(bin = "bwrap") {
  if (bwrapChecked.has(bin)) return bwrapChecked.get(bin);
  const r = spawnSync(bin, ["--ro-bind", "/", "/", "--unshare-pid", "--dev", "/dev", "--proc", "/proc", "true"], { stdio: "ignore", timeout: 10e3 });
  const ok = r.status === 0;
  bwrapChecked.set(bin, ok);
  return ok;
}

const under = (child, parent) => child === parent || child.startsWith(parent.endsWith("/") ? parent : parent + "/");

// A normal repo has .git as a directory; a linked worktree has it as a file
// pointing at <main>/.git/worktrees/<name>, whose commondir points back at the
// main .git. The sandbox needs the common dir for objects/refs and the worktree
// gitdir for index/HEAD — while hooks and config stay read-only either way.
function gitPointer(dir) {
  const file = path.join(dir, ".git");
  try {
    const st = fs.statSync(file);
    if (st.isDirectory()) return { type: "dir", dir: file };
    if (!st.isFile()) return null;
    const m = fs.readFileSync(file, "utf8").match(/^gitdir:\s*(.+)$/m);
    // A blank gitdir ("gitdir:   ") would resolve to the project dir itself,
    // making hooks/ and config/ of the PROJECT root look like git internals.
    const target = m?.[1].trim();
    if (!target) return null;
    const gitDir = path.resolve(dir, target);
    let common = gitDir;
    try {
      const rel = fs.readFileSync(path.join(gitDir, "commondir"), "utf8").trim();
      if (rel) common = path.resolve(gitDir, rel);
    } catch {}
    return { type: "worktree", file, gitDir, common };
  } catch { return null; }
}

// Agent configs at the project root that the owner's unsandboxed CLIs would
// trust if a worker planted or rewrote them: MCP server lists and agent
// settings/hook folders. Existing ones are bound read-only like the git data.
export const AGENT_CONFIGS = [".mcp.json", ".claude", ".cursor", ".codex", ".gemini", ".vscode/mcp.json", "kilo.json", "opencode.json", ".opencode"];

// The existing AGENT_CONFIGS paths under proj. lstatSync (not stat) so a
// symlink is skipped rather than followed: a link could point the read-only
// bind at something outside the project. Absent entries are not listed —
// bwrap can't bind what doesn't exist; the guard's allowed-files check still
// flags a newly created one.
const agentConfigs = (proj) => AGENT_CONFIGS
  .map((x) => path.join(proj, x))
  .filter((p) => {
    try { return !fs.lstatSync(p).isSymbolicLink(); } catch { return false; }
  });

// What stays read-only inside a project bind: ALL of its git data and its
// .constance/ folder. Workers never write either; Constance (the controller)
// makes every commit, ref change and .constance/ write herself, on the host.
//   - a plain repo: <proj>/.git
//   - a linked worktree: its `.git` pointer file and the main repo's whole git
//     dir (objects, refs, config, hooks, worktrees/<name> with its commondir)
// Without this a worker could plant `commondir`, a ref or a config that host
// git later trusts (core.fsmonitor runs on the next `git status`).
export function protectedPaths(proj) {
  const out = [];
  const gi = gitPointer(proj);
  if (gi?.type === "dir") out.push(gi.dir);
  else if (gi?.type === "worktree") out.push(gi.file, gi.common, gi.gitDir);
  out.push(path.join(proj, ".constance"), ...agentConfigs(proj));
  return out;
}

// The --ro-bind args for protectedPaths. .constance/ is made on the host first
// (bwrap can only bind what exists); a .constance that is not a plain folder is
// refused, so nothing launches.
export function protectedBinds(proj, exists = (p) => fs.existsSync(p)) {
  const a = [];
  const gi = gitPointer(proj);
  if (gi?.type === "dir") a.push("--ro-bind", gi.dir, gi.dir);
  else if (gi?.type === "worktree") {
    a.push("--ro-bind", gi.file, gi.file);
    // A pointer at a git dir that doesn't exist fails closed: if it pointed
    // inside the project, the worker could create it (with a config of its
    // choosing) for host git to trust later.
    if (!exists(gi.common)) throw new Error(`ENOENT: the git dir ${gi.common} named by ${gi.file} is missing`);
    a.push("--ro-bind", gi.common, gi.common);
  }
  const dc = path.join(proj, ".constance");
  let st = null;
  try { st = fs.lstatSync(dc); } catch {}
  if (st && !st.isDirectory()) throw new Error(`${dc} is not a plain folder`);
  if (!st) fs.mkdirSync(dc);
  a.push("--ro-bind", dc, dc);
  // Existing agent configs (AGENT_CONFIGS) go read-only on top of the
  // writable project bind, after .constance. Absent ones are not bound —
  // bwrap can't bind what doesn't exist; the guard's allowed-files check
  // still flags a newly created one.
  for (const p of agentConfigs(proj)) a.push("--ro-bind", p, p);
  return a;
}

// The optional per-job keyring login (constance-keyring-login.mjs
// prepareLogin's { env, files }): env names must be plain variable names —
// they are interpolated into no argv at all (the values ride the spawn env
// into bwrap, which passes its environment through) — and files are absolute
// paths inside the job tmp, either plain (bound read-only at the /tmp/<name>
// the tmp already gives them) or { path, dest } entries whose dest names an
// absolute path under the sandbox home ("$HOME/..." expanded there; checked
// in sandboxArgs). Values are never written into argv, logs or errors: only
// names. Returns { env, files, names }.
function loginParts(login) {
  const out = { env: {}, files: [], names: [] };
  if (login == null) return out;
  if (typeof login !== "object" || Array.isArray(login)) throw new Error("login must be { env: {...}, files: [...] }");
  const le = login.env ?? {};
  if (typeof le !== "object" || le === null || Array.isArray(le)) throw new Error("login.env must be an object of NAME -> value");
  for (const [k, v] of Object.entries(le)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error(`login env name ${JSON.stringify(k)} is not a valid variable name`);
    if (typeof v !== "string") throw new Error(`login env ${k} is not a string`);
    out.env[k] = v;
    out.names.push(k);
  }
  const lf = login.files ?? [];
  if (!Array.isArray(lf)) throw new Error("login.files must be an array of absolute paths or { path, dest } entries");
  for (const f of lf) {
    if (typeof f === "string") {
      if (f === "" || !path.isAbsolute(f)) throw new Error(`login file ${JSON.stringify(f)} is not an absolute path`);
      out.files.push({ path: f, dest: null });
      continue;
    }
    if (f && typeof f === "object" && !Array.isArray(f)) {
      const p = f.path, d = f.dest;
      if (typeof p !== "string" || p === "" || !path.isAbsolute(p)) throw new Error(`login file path ${JSON.stringify(p)} is not an absolute path`);
      if (d != null && (typeof d !== "string" || d.trim() === "")) throw new Error(`login file dest for ${p} is not a non-empty string`);
      out.files.push({ path: p, dest: typeof d === "string" ? d.trim() : null });
      continue;
    }
    throw new Error(`login file ${JSON.stringify(f)} is not an absolute path or a { path, dest } entry`);
  }
  return out;
}

// A { path, dest } login file's mount point inside the sandbox: "$HOME/..."
// (or "${HOME}/...") expanded against the sandbox home — the empty tmpfs, so
// the real home folder is never touched — or a literal absolute path. Refused:
// anything not strictly under home, any ".." segment, the home folder itself,
// the project folder or anything under it (a login file is not project
// content), and anything that is or contains a protected (read-only) path.
function loginDest(dest, home, proj, prot) {
  let d = dest;
  if (d === "$HOME" || d.startsWith("$HOME/")) d = home + d.slice("$HOME".length);
  else if (d === "${HOME}" || d.startsWith("${HOME}/")) d = home + d.slice("${HOME}".length);
  if (d.split("/").includes("..")) throw new Error(`login file dest ${JSON.stringify(dest)} contains '..'`);
  if (!path.isAbsolute(d)) throw new Error(`login file dest ${JSON.stringify(dest)} is not an absolute path under the sandbox home`);
  const p = path.resolve(d);
  if (p === home || !under(p, home)) throw new Error(`login file dest ${JSON.stringify(dest)} is outside the sandbox home`);
  if (p === proj || under(p, proj)) throw new Error(`login file dest ${JSON.stringify(dest)} is inside the project`);
  if (prot.some((r) => under(p, r) || under(r, p))) throw new Error(`login file dest ${JSON.stringify(dest)} covers a protected path`);
  return p;
}

// The bwrap argv (without the command) for one job. `extraRw` takes absolute
// folders that also belong to the agent (a non-seated account's login home);
// `extraRead` takes absolute paths bound read-only on top of the home binds —
// after the empty-home tmpfs and the toolchain binds, before the project and
// its protected read-only binds, so it can never shadow them.
// `login` ({ env, files }) is a prepared keyring login: it replaces the bus
// proxy entirely (never pass busSock with it), each file must be a plain file
// inside the job tmp and is bound read-only — at the path the tmp already
// gives it inside (/tmp/…) unless the entry's `dest` names a spot under the
// sandbox home — and env vars reach the agent through the spawn env only
// (bwrap passes its environment through; there is no --clearenv and no
// --setenv), so values stay out of every argv and log.
// Order matters: bwrap applies mounts in order, so the empty home comes first
// and every bind on top of it after.
export function sandboxArgs({ agent, dir, tmp, env = process.env, extraRw = [], extraRead = [], keyringAgents = [], busSock = "", readOnly = [], login = null }) {
  const lg = loginParts(login);
  const problem = sandboxProblem(agent, keyringAgents, login);
  if (problem) throw new Error(`${agent} can't run sandboxed: ${problem}`);
  if (login && busSock) throw new Error("a prepared keyring login replaces the bus proxy: pass login or busSock, not both");
  assertProjectDir(dir, env);
  const home = path.resolve(env.HOME || os.homedir());
  const proj = fs.realpathSync(dir);
  if (under(home, proj)) throw new Error("the project folder can't be the home folder or above it");
  const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
  const a = [
    "--ro-bind", "/", "/",
    "--dev", "/dev",
    "--proc", "/proc",
    "--tmpfs", `/run/user/${uid}`,
    "--bind", tmp, "/tmp",
    "--tmpfs", home,                      // an empty home: nothing of the owner's is visible
    "--tmpfs", path.join(home, ".cache"), // throwaway caches
    "--unshare-pid", "--unshare-ipc", "--unshare-uts",
    // When the CLI exits, everything it left running in the sandbox goes too
    // (Copilot starts its own dbus-daemons, Cursor a language server). bwrap's
    // parent is the job's `sh` wrapper, which lives exactly as long as the job.
    "--die-with-parent",
  ];
  const exists = (p) => { try { fs.statSync(p); return true; } catch { return false; } };
  // extraRw is bound verbatim, so it must never be able to mount the real home
  // (or "/") back over the empty-home tmpfs, or land on top of a read-only bind
  // and re-expose it writable. Refuse the home folder, any parent of it ("/"
  // included), and anything that is or contains a read-only bind destination.
  const roPaths = HOME_RO.map((r) => path.join(home, r)).filter(exists);
  // ALL of the project's git data and .constance/ (protectedPaths) are read-only:
  // extraRw may neither land inside one nor contain one.
  const prot = protectedPaths(proj);
  // Blank and non-string entries are dropped before resolving: "" would
  // resolve to the process cwd and bind it writable.
  const extra = extraRw.filter((p) => typeof p === "string" && p.trim() !== "");
  for (const raw of extra) {
    const p = path.resolve(raw);
    if (p === "/" || under(home, p) || roPaths.some((r) => under(r, p)) || prot.some((r) => under(r, p) || under(p, r))) {
      throw new Error(`extraRw ${p} would reopen the home folder or cover the project's git data or another read-only bind`);
    }
  }
  // extraRead is bound verbatim read-only, so the same refusals apply as for
  // extraRw — and each path must be absolute (a relative one would resolve
  // against the caller's cwd, not anything the sandbox means).
  const reads = extraRead.filter((p) => typeof p === "string" && p.trim() !== "");
  for (const raw of reads) {
    if (!path.isAbsolute(raw)) throw new Error(`extraRead ${raw} is not an absolute path`);
    const p = path.resolve(raw);
    if (p === "/" || under(home, p) || under(p, proj) || under(proj, p) || prot.some((r) => under(r, p) || under(p, r))) {
      throw new Error(`extraRead ${p} would reopen the home folder or cover the project dir or the project's git data`);
    }
  }
  for (const rel of HOME_RO) {
    const p = path.join(home, rel);
    if (exists(p)) a.push("--ro-bind", p, p);
  }
  const rw = [...profile(agent).rw.map((r) => path.join(home, r)), ...extra.map((p) => path.resolve(p))];
  // A profile `ro` path that does not exist yet can't be bound, and without a
  // mask the agent could create it inside a writable bind — persisting a file
  // the profile meant to keep read-only (or unwritable). For each missing `ro`
  // path, find its deepest existing ancestor; when that sits inside a writable
  // bind, cover it with a tmpfs and bind each existing child back, so new
  // paths land on throwaway tmpfs while existing files stay usable. Sorted by
  // path length so an ancestor is masked before any descendant of it. This
  // creates nothing on the host: the tmpfs exists only inside the sandbox.
  // The walk runs BEFORE the rw loop mkdirs missing profile dirs: a dir that
  // is only being created for a first login is empty — nothing to protect —
  // and masking it would keep the agent from writing anything there at all.
  const masks = new Set();
  for (const rel of profile(agent).ro || []) {
    const target = path.join(home, rel);
    if (exists(target)) continue;
    let e = target;
    while (!exists(e) && path.dirname(e) !== e) e = path.dirname(e);
    if (exists(e) && fs.statSync(e).isDirectory() && rw.some((p) => under(e, p))) masks.add(e);
  }
  // A login file's { path, dest } is bound read-only at dest inside the sandbox
  // home, and bwrap CREATES any missing mount-point folders/file there — inside
  // whatever is mounted at that spot. Under a real writable bind (the agent's
  // own folder, e.g. antigravity's $HOME/.gemini/...) that creation lands in the
  // owner's home: an empty token file nobody asked for. For each dest missing
  // on the host, mask its deepest existing ancestor — counting the rw folders
  // the loop below is about to mkdir — exactly like a missing `ro` path, so
  // bwrap makes the mount point on throwaway tmpfs instead. A dest that already
  // exists needs no mask: bwrap binds over the existing file and creates
  // nothing. Resolved here (not at bind time below) so the masks are in place.
  const loginDst = new Map();
  const rwSet = new Set(rw);
  for (const f of lg.files) {
    if (f.dest == null) continue;
    const dst = loginDest(f.dest, home, proj, prot);
    loginDst.set(f, dst);
    if (exists(dst)) continue;
    let e = dst;
    while (!exists(e) && !rwSet.has(e) && path.dirname(e) !== e) e = path.dirname(e);
    if (rw.some((p) => under(e, p)) && (!exists(e) || fs.statSync(e).isDirectory())) masks.add(e);
  }
  for (const p of rw) {
    // The agent's own folders are made if missing, so a first login can land.
    if (!exists(p) && under(p, home)) fs.mkdirSync(p, { recursive: true });
    if (exists(p)) a.push("--bind", p, p);
  }
  for (const d of [...masks].sort((x, y) => x.length - y.length)) {
    a.push("--tmpfs", d);
    for (const c of fs.readdirSync(d)) a.push("--bind", path.join(d, c), path.join(d, c));
  }
  for (const rel of profile(agent).files || []) {
    const p = path.join(home, rel);
    if (exists(p) && fs.statSync(p).isFile()) a.push("--bind", p, p);
  }
  // The profile's `ro` paths sit on top of its writable binds: readable, never
  // writable. Same exists() guard — bwrap can't bind what isn't there.
  for (const rel of profile(agent).ro || []) {
    const p = path.join(home, rel);
    if (exists(p)) a.push("--ro-bind", p, p);
  }
  // extraRead sits on top of the home/toolchain binds but below the project
  // bind and its protected read-only binds: readable inside, never writable,
  // and never able to shadow .git or .constance. --ro-bind-try so a path that
  // vanished since the check still launches.
  for (const p of reads) a.push("--ro-bind-try", p, p);
  a.push("--bind", proj, proj);
  a.push(...protectedBinds(proj, exists));
  // Folders inside the project that only the controller writes (her
  // .constance/ with handoff.md, backlog.md and rules.md) go back read-only on
  // top of the writable project bind. Only paths inside the project count, and
  // only existing ones (bwrap can't bind a missing path; the caller makes it).
  for (const raw of readOnly) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    if (!exists(raw)) continue;
    const p = fs.realpathSync(raw);
    if (p !== proj && under(p, proj)) a.push("--ro-bind", p, p);
  }
  // A prepared keyring login's files: each must be a plain file inside the job
  // tmp (realpath both sides, so a symlink can't point the bind outside). A
  // plain entry is bound read-only at the path the tmp already gives it
  // inside — /tmp is the job tmp, so the file sits at /tmp/<name> and the
  // ro-bind makes just that file unwritable without moving it. A { path,
  // dest } entry lands at dest instead (loginDest: under the sandbox home,
  // read-only), so the agent finds its login where its own config expects.
  if (lg.files.length) {
    let tmpReal;
    try { tmpReal = fs.realpathSync(tmp); } catch { throw new Error(`login files need the job tmp to exist: ${tmp}`); }
    for (const f of lg.files) {
      let real;
      try { real = fs.realpathSync(f.path); } catch { throw new Error(`login file ${f.path} does not exist`); }
      if (!fs.statSync(real).isFile()) throw new Error(`login file ${f.path} is not a plain file`);
      if (!under(real, tmpReal)) throw new Error(`login file ${f.path} is outside the job tmp`);
      const dst = f.dest == null ? path.join("/tmp", path.relative(tmpReal, real)) : loginDst.get(f);
      a.push("--ro-bind", real, dst);
    }
  }
  // Keyring agents get the filtered proxy's socket as their only bus.
  if (busSock) a.push("--bind", busSock, `/run/user/${uid}/bus`);
  a.push("--chdir", proj);
  return a;
}

// The environment inside: no bus (unless the keyring proxy is given), no
// ssh-agent, no display, temp in /tmp. Qt is pinned to its offscreen platform:
// the owner's session exports QT_QPA_PLATFORM=wayland;xcb, and with no display
// socket inside, qml6 (even `qml6 --help`) and other Qt tools abort with
// SIGABRT and leave a core dump instead of running headless.
//
// Only allowlisted variables cross into the box (ENV_KEEP, ENV_KEEP_PREFIX), so a
// token the owner exported in their shell (GITHUB_TOKEN, OPENAI_API_KEY, AWS_*...)
// never reaches a worker that has network. Names an account login needs (CODEX_HOME
// and friends) are on the list; anything else a caller must pass on purpose in `keep`.
export const ENV_KEEP = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LANGUAGE", "TERM", "COLORTERM", "TZ",
  "NO_COLOR", "FORCE_COLOR", "EDITOR", "VISUAL", "PAGER",
  "CLAUDE_CONFIG_DIR", "CODEX_HOME", "GROK_HOME",
  "GOPATH", "GOROOT", "GOCACHE", "GOMODCACHE", "CARGO_HOME", "RUSTUP_HOME", "RUSTUP_TOOLCHAIN",
  "NVM_DIR", "NVM_BIN", "BUN_INSTALL", "PNPM_HOME", "JAVA_HOME", "VIRTUAL_ENV", "PYENV_ROOT",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
  "http_proxy", "https_proxy", "no_proxy", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY",
]);
export const ENV_KEEP_PREFIX = ["LC_", "XDG_", "CONSTANCE_", "MISE_"];
const SECRETISH = /(TOKEN|SECRET|PASSW|API_?KEY|CREDENTIAL|COOKIE|PRIVATE)/i;
export function sandboxEnv(env = process.env, agent = "", withBus = false, keep = []) {
  const want = new Set(Array.isArray(keep) ? keep.map(String) : []);
  const e = {};
  for (const [k, v] of Object.entries(env || {})) {
    if (typeof v !== "string") continue;
    const listed = ENV_KEEP.has(k) || ENV_KEEP_PREFIX.some((p) => k.startsWith(p));
    // A prefix match never carries a secret-looking name (CONSTANCE_FOO_TOKEN stays out);
    // only an explicit `keep` name may.
    if (want.has(k) || (listed && !(SECRETISH.test(k) && !ENV_KEEP.has(k)))) e[k] = v;
  }
  e.TMPDIR = "/tmp"; e.QT_QPA_PLATFORM = "offscreen";
  for (const k of ["DBUS_SESSION_BUS_ADDRESS", "SSH_AUTH_SOCK", "SSH_AGENT_PID", "GPG_AGENT_INFO", "WAYLAND_DISPLAY", "DISPLAY", "XAUTHORITY"]) delete e[k];
  if (withBus) e.DBUS_SESSION_BUS_ADDRESS = `unix:path=/run/user/${typeof process.getuid === "function" ? process.getuid() : 1000}/bus`;
  return { ...e, ...(profile(agent)?.env || {}) };
}

// Runs the keyring proxy for exactly as long as the sandboxed agent: the proxy
// and bwrap share one process group, so Stop's group kill ends both.
const PROXY_SH = 'sock="$1"; bus="$2"; shift 2; xdg-dbus-proxy "$bus" "$sock" --filter --talk=org.freedesktop.secrets & p=$!; ' +
  'i=0; while [ ! -S "$sock" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done; "$@"; s=$?; kill $p 2>/dev/null; rm -f "$sock"; rmdir "$(dirname "$sock")" 2>/dev/null; exit $s';

// Every job is `sh` running bwrap (never exec'd), so bwrap's parent outlives
// the short-lived `delegate` call and --die-with-parent ties the sandbox to the job.
const PLAIN_SH = '"$@"; exit $?';

// { cmd: [cmd, ...args], env } for one sandboxed job, or a thrown reason when
// it can't be sandboxed (then nothing is launched with prompts off).
export function sandboxLaunch(argv, opts, bin = "bwrap") {
  if (!bwrapWorks(bin)) throw new Error("bubblewrap (bwrap) is missing or can't run here, so no agent is launched with its prompts off");
  const env = opts.env || process.env;
  const lg = loginParts(opts.login);
  const problem = sandboxProblem(opts.agent, opts.keyringAgents || [], opts.login);
  if (problem) throw new Error(`${opts.agent} can't run sandboxed: ${problem}`);
  // A prepared keyring login replaces the bus proxy: no xdg-dbus-proxy, no
  // --talk=org.freedesktop.secrets, no DBUS_SESSION_BUS_ADDRESS inside.
  const keyring = !!profile(opts.agent)?.keyring && !opts.login;
  // The proxy (started first by PROXY_SH) creates this socket before bwrap
  // runs, so bwrap binds the socket itself as the agent's only bus.
  // It lives in a private folder in the runtime dir: socket paths are capped at
  // 108 bytes, and a long temp path would be cut short.
  let busSock = "";
  if (keyring) {
    if (!env.DBUS_SESSION_BUS_ADDRESS) throw new Error(`${opts.agent} needs the keyring, but there is no session bus`);
    const run = env.XDG_RUNTIME_DIR && fs.existsSync(env.XDG_RUNTIME_DIR) ? env.XDG_RUNTIME_DIR : os.tmpdir();
    busSock = path.join(fs.mkdtempSync(path.join(run, "constance-bus-")), "bus");
  }
  const box = [bin, ...sandboxArgs({ ...opts, busSock }), "--", ...argv];
  const cmd = keyring
    ? ["sh", "-c", PROXY_SH, "sh", busSock, env.DBUS_SESSION_BUS_ADDRESS, ...box]
    : ["sh", "-c", PLAIN_SH, "sh", ...box];
  // The login env vars ride the spawn env only (never argv, never --setenv):
  // bwrap passes its environment through to the agent inside, and the names —
  // kept on lg.names for logs — are all that ever surface.
  return { cmd, env: { ...sandboxEnv(env, opts.agent, keyring, opts.keepEnv), ...lg.env } };
}

// ---------------------------------------------------------------- the self-merge suite
// A copy's tests are code the worker wrote, so the self-merge suite runs in the
// same kind of box as a worker, only tighter: no network (its own empty net
// namespace), nothing under /run (no session or system bus, no ssh-agent, no
// display), the real home an empty tmpfs with only the toolchains back
// read-only, and HOME plus every XDG dir pointed into the job's own temp folder.
// Writable: the worktree (minus its git data and .constance/) and that temp
// folder. The environment starts EMPTY, so no token or socket path leaks in.
export function suiteArgs({ dir, tmp, env = process.env }) {
  const home = path.resolve(env.HOME || os.homedir());
  const proj = fs.realpathSync(dir);
  if (under(home, proj)) throw new Error("the project folder can't be the home folder or above it");
  const exists = (p) => { try { fs.statSync(p); return true; } catch { return false; } };
  const a = [
    "--ro-bind", "/", "/",
    "--dev", "/dev",
    "--proc", "/proc",
    "--tmpfs", "/run",
    "--bind", tmp, "/tmp",
    "--tmpfs", home,
    "--unshare-net", "--unshare-pid", "--unshare-ipc", "--unshare-uts",
    "--new-session", "--die-with-parent",
  ];
  for (const rel of HOME_RO) {
    const p = path.join(home, rel);
    if (exists(p)) a.push("--ro-bind", p, p);
  }
  a.push("--bind", proj, proj);
  a.push(...protectedBinds(proj, exists));
  a.push("--chdir", proj);
  return a;
}

export function suiteEnv(env = process.env) {
  const h = "/tmp/home";
  return {
    PATH: env.PATH || "/usr/local/bin:/usr/bin:/bin",
    LANG: env.LANG || "C.UTF-8",
    HOME: h, TMPDIR: "/tmp", CI: "1",
    // Qt headless: there is no display in the box, and Qt tools abort
    // (SIGABRT, core dump) on the session's wayland;xcb.
    QT_QPA_PLATFORM: "offscreen",
    XDG_CONFIG_HOME: `${h}/.config`, XDG_STATE_HOME: `${h}/.local/state`, XDG_DATA_HOME: `${h}/.local/share`,
    XDG_CACHE_HOME: `${h}/.cache`, XDG_RUNTIME_DIR: "/tmp/run",
    npm_config_cache: `${h}/.npm`, npm_config_update_notifier: "false",
  };
}

// { cmd, env } running `sh -c command` in the suite box. The fake home folders
// are made inside tmp on the host first.
export function suiteLaunch(command, { dir, tmp, env = process.env }, bin = "bwrap") {
  if (!bwrapWorks(bin)) throw new Error("bubblewrap (bwrap) is missing or can't run here, so the suite can't run sandboxed");
  for (const d of ["home/.config", "home/.local/state", "home/.local/share", "home/.cache", "run"]) fs.mkdirSync(path.join(tmp, d), { recursive: true, mode: 0o700 });
  return { cmd: [bin, ...suiteArgs({ dir, tmp, env }), "--", "sh", "-c", command], env: suiteEnv(env) };
}
