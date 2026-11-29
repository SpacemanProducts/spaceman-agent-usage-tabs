// Clean uninstall / reset for the plugin and Constance (job 914).
//
// Every place the plugin and Constance keep state, found by reading bin/:
//
//   <stateHome>/omarchy/agent-usage-tabs/           the plugin's own state dir
//     data.json, collector.log, diag-state.json, settings.json, agent-logins.json,
//     agent-installs.json, folder-usage.json, folder-preferences.json, ...
//     constance/          instance A's job state (jobs.json, log.jsonl, queue.json,
//                         goal-queue.json, history.jsonl, reviews.json, scorecard.json,
//                         lessons.json, wall.json, spare.json, morning.json, ...)
//     constance-b/, constance-c/   instances B and C (same layout)
//     constance-shared/   the shared dir (job counter, repo claims)
//   <worktrees>/          Constance's copy worktrees (/var/tmp/constance-worktrees,
//                         with b/ and c/ subfolders for instances B and C), one
//                         git worktree per job on branch constance*/job-N
//   <project>/.constance/ per-project Constance state: handoff.md, backlog.md,
//                         rules.md, done-<id>.json files
//
// NEVER touched: the plugin folder itself, the owner's agent configs
// (~/.claude, ~/.codex, ~/.grok, ~/.gemini, ~/.config/devin, ...), Omarchy's own
// agent account records (<stateHome>/omarchy/agents/), the backups dir
// (<dataHome>/agent-usage-tabs-backups, written by bin/backup.sh), and anything
// outside the allowed roots. The plugin keeps no cache dir of its own; the
// uninstall scope still sweeps the two conventional cache paths in case one
// ever appears.
//
//   plan({home, projects, keepSettings, scope, ...}) -> { remove, keep }
//   run(planResult, {dryRun = true, git, home, worktreeRoot}) -> [lines]
//   main(argv) for `--dry-run` (default) / `--yes`, `--scope`, `--home`,
//   `--project`, `--worktrees`.
//
// scope "reset"      clears Constance's job state: every constance* dir in the
//                    plugin state dir, every worktree, every <project>/.constance.
//                    Settings, meter data, logs and backups stay.
// scope "uninstall"  reset, plus the whole plugin state dir (settings.json too,
//                    unless keepSettings) and the conventional cache paths.
//
// run() removes only when dryRun === false, only paths under `home` or the
// worktree root, refuses symlinks that escape those roots, and removes git
// worktrees with `git worktree remove --force` through the injected git runner —
// it never rm's a repo's .git.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const SCOPES = ["reset", "uninstall"];
export const INSTANCE_DIR = /^constance(?:-[a-z])?(?:-shared)?$/;

// The owner's own agent config/login folders. Listed so the plan can show they
// are kept; nothing here is ever a remove candidate.
export const AGENT_CONFIGS = [
  ".claude", ".codex", ".grok", ".gemini", ".config/devin", ".config/antigravity",
  ".copilot", ".cursor", ".config/cursor", ".config/kilo", ".kilo", ".config/qwen",
];

const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

// Same rule as bin/constance-worktree.mjs worktreeRoot(), but never process.env:
// the caller's home/worktrees options decide, so tests stay inside a fake home.
function defaultWorktreeRoot(home) {
  if (fs.existsSync("/var/tmp")) return "/var/tmp/constance-worktrees";
  return path.join(home, ".cache", "constance-worktrees");
}

// Every constance* state dir (instances A/B/C plus -shared) inside the plugin's
// state dir, whether or not it exists yet — the plan lists what is there.
function constanceDirs(stateDir) {
  let names = [];
  try { names = fs.readdirSync(stateDir); } catch {}
  const found = names.filter((n) => INSTANCE_DIR.test(n)).map((n) => path.join(stateDir, n));
  for (const n of ["constance", "constance-b", "constance-c", "constance-shared"]) {
    const p = path.join(stateDir, n);
    if (!found.includes(p)) found.push(p);
  }
  return found;
}

// Worktrees recorded in every instance's jobs.json, mapped to the repo that
// owns them (the job's repo/mainDir/dir). Orphan worktree folders (no jobs.json
// entry) are still listed; run() resolves their repo through the git runner.
function recordedWorktrees(dirs) {
  const map = new Map();
  for (const dir of dirs) {
    let d;
    try { d = JSON.parse(fs.readFileSync(path.join(dir, "jobs.json"), "utf8")); } catch { continue; }
    for (const j of Array.isArray(d.jobs) ? d.jobs : []) {
      if (j && typeof j.worktree === "string" && j.worktree) {
        map.set(j.worktree, j.repo || j.mainDir || j.dir || "");
      }
    }
  }
  return map;
}

// All job-* folders under the worktree root (including the b/ and c/ instance
// subfolders), merged with the jobs.json records.
function worktreeDirs(root, recorded) {
  const out = new Map(recorded);
  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && /^job-\d+$/.test(e.name)) out.set(p, out.get(p) || "");
      else if (e.isDirectory() && depth === 0 && ["a", "b", "c"].includes(e.name)) walk(p, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}

export function plan({
  home,
  projects = [],
  keepSettings = false,
  scope = "reset",
  stateHome,
  dataHome,
  cacheHome,
  worktrees,
  pluginDir = "",
} = {}) {
  if (!home) throw new Error("plan() needs a home folder");
  if (!SCOPES.includes(scope)) throw new Error(`scope must be one of ${SCOPES.join(", ")}`);
  home = path.resolve(home);
  stateHome = path.resolve(stateHome || path.join(home, ".local", "state"));
  dataHome = path.resolve(dataHome || path.join(home, ".local", "share"));
  cacheHome = path.resolve(cacheHome || path.join(home, ".cache"));
  const wtRoot = path.resolve(worktrees || defaultWorktreeRoot(home));
  const stateDir = path.join(stateHome, "omarchy", "agent-usage-tabs");

  const remove = [];
  const keep = [];
  const addRemove = (p, why, extra = {}) => remove.push({ path: p, why, ...extra });
  const addKeep = (p, why) => { if (p && exists(p)) keep.push({ path: p, why }); };

  // --- Constance job state -------------------------------------------------
  const dirs = constanceDirs(stateDir);
  const recorded = recordedWorktrees(dirs);
  for (const d of dirs) {
    if (exists(d)) addRemove(d, "Constance instance state (jobs, queue, logs, lessons, wall/spare/scorecard files)");
  }
  for (const [wt, repo] of worktreeDirs(wtRoot, recorded)) {
    if (exists(wt)) addRemove(wt, "Constance copy worktree", { kind: "worktree", repo });
  }
  for (const proj of projects) {
    const cdir = path.join(path.resolve(proj), ".constance");
    if (exists(cdir)) addRemove(cdir, "per-project Constance state (handoff, backlog, rules, done files)");
  }

  // --- uninstall-only -------------------------------------------------------
  if (scope === "uninstall") {
    const skip = keepSettings ? new Set([path.join(stateDir, "settings.json")]) : new Set();
    if (exists(stateDir)) {
      for (const name of fs.readdirSync(stateDir)) {
        if (INSTANCE_DIR.test(name)) continue; // already listed above
        const p = path.join(stateDir, name);
        if (skip.has(p)) continue;
        addRemove(p, "plugin state (settings, meter data, logs, login/install records)");
      }
    }
    for (const c of [path.join(cacheHome, "agent-usage-tabs"), path.join(cacheHome, "omarchy", "agent-usage-tabs")]) {
      if (exists(c)) addRemove(c, "plugin cache");
    }
  }

  // --- what is kept ----------------------------------------------------------
  if (scope === "reset" || keepSettings) addKeep(path.join(stateDir, "settings.json"), "panel settings");
  if (scope === "reset") addKeep(stateDir, "plugin meter state (data.json, collector log, usage records)");
  addKeep(path.join(dataHome, "agent-usage-tabs-backups"), "backups are never removed");
  if (pluginDir) keep.push({ path: path.resolve(pluginDir), why: "the plugin folder itself is never removed" });
  const accounts = path.join(stateHome, "omarchy", "agents");
  addKeep(accounts, "Omarchy's own agent account records, not the plugin's");
  for (const rel of AGENT_CONFIGS) addKeep(path.join(home, rel), "the owner's agent config/login — never touched");

  return { scope, home, stateDir, worktreeRoot: wtRoot, remove, keep };
}

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (p, root) => p === root || p.startsWith(root + path.sep);

// The roots run() may delete under: the given home and the worktree root.
// Everything else — backups, agent configs, the plugin folder, any other
// project — is refused even if a plan entry names it.
function allowedRoots({ home, worktreeRoot }) {
  const roots = [real(home)];
  const wt = real(worktreeRoot || defaultWorktreeRoot(home));
  if (!roots.includes(wt)) roots.push(wt);
  return roots;
}

// A path may be removed only when it and every symlink on the way stay inside
// an allowed root. Checks the lexical ancestors (a symlinked parent could
// point outside even when the resolved path looks fine). Returns the resolved
// path or null when refused.
function safePath(p, roots) {
  const abs = path.resolve(p);
  const r = real(abs);
  if (!roots.some((root) => inside(r, root))) return null;
  let cur = abs;
  const missing = [];
  while (!exists(cur)) { missing.unshift(path.basename(cur)); cur = path.dirname(cur); }
  for (let i = 0; i <= missing.length; i++) {
    const probe = i === 0 ? cur : path.join(cur, ...missing.slice(0, i));
    try {
      if (fs.lstatSync(probe).isSymbolicLink()) {
        const target = fs.realpathSync(probe); // throws on a broken link: refuse
        if (!roots.some((root) => inside(target, root))) return null;
      }
    } catch { return null; }
  }
  return r;
}

const defaultGit = (cwd, args) => {
  try {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    return { status: r.status ?? 1, stdout: r.stdout || "", stderr: r.stderr || "" };
  } catch (e) {
    return { status: 1, stdout: "", stderr: String(e && e.message || e) };
  }
};

// The main worktree of the repo a worktree belongs to: the first entry of
// `git worktree list --porcelain`, run inside the worktree itself.
function mainWorktree(git, wt) {
  const r = git(wt, ["worktree", "list", "--porcelain"]);
  if (r.status !== 0) return "";
  const m = /^worktree (.+)$/m.exec(r.stdout || "");
  return m ? m[1].trim() : "";
}

function removeWorktree(git, wt, repo, lines) {
  // A recorded repo wins; otherwise ask git which repo this worktree belongs to.
  const main = repo && isDir(repo) ? repo : mainWorktree(git, wt);
  if (!main) { lines.push(`kept ${wt} (could not find its repository; nothing removed)`); return; }
  const r = git(main, ["worktree", "remove", "--force", wt]);
  if (r.status !== 0) {
    lines.push(`kept ${wt} (git worktree remove failed: ${(r.stderr || r.stdout || "").trim().slice(-160)})`);
    return;
  }
  git(main, ["worktree", "prune"]);
  lines.push(`removed worktree ${wt}`);
}

function removePath(p, resolved, lines) {
  try {
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink()) { fs.unlinkSync(p); lines.push(`removed link ${p}`); return; }
    fs.rmSync(p, { recursive: true, force: true });
    lines.push(`removed ${p}`);
  } catch (e) {
    lines.push(`kept ${p} (${String(e && e.message || e).slice(-160)})`);
  }
}

// plan() output -> human lines. dryRun (default true) only describes; with
// dryRun === false it deletes. git is the injected runner (cwd, args) ->
// {status, stdout, stderr}; home/worktreeRoot define the allowed roots.
export function run(planResult, { dryRun = true, git = defaultGit, home, worktreeRoot } = {}) {
  const lines = [];
  const roots = allowedRoots({ home: home || planResult.home || process.env.HOME || os.homedir(), worktreeRoot: worktreeRoot || planResult.worktreeRoot });
  for (const entry of planResult.remove || []) {
    const p = entry.path;
    if (!exists(p)) continue;
    if (dryRun) {
      const kind = entry.kind === "worktree" ? "worktree " : "";
      lines.push(`would remove ${kind}${p} (${entry.why})`);
      continue;
    }
    const resolved = safePath(p, roots);
    if (!resolved) { lines.push(`refused ${p} (outside the allowed roots or through an escaping symlink)`); continue; }
    if (entry.kind === "worktree") {
      // A .git pointer means a real git worktree: only `git worktree remove`
      // may take it (never rm a repo's git data). No .git at all is just a
      // leftover folder — safe to delete as data.
      if (exists(path.join(p, ".git"))) removeWorktree(git, p, entry.repo, lines);
      else removePath(p, resolved, lines);
      continue;
    }
    removePath(p, resolved, lines);
  }
  if (dryRun) lines.push("dry run: nothing was removed (pass --yes to really remove)");
  return lines;
}

export function main(argv = process.argv.slice(2), io = console.log) {
  const opts = { scope: "reset", dryRun: true, projects: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = (name) => a.includes("=") ? a.split("=").slice(1).join("=") : argv[++i];
    if (a === "--yes" || a === "--no-dry-run") opts.dryRun = false;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--keep-settings") opts.keepSettings = true;
    else if (a.startsWith("--scope")) opts.scope = val("--scope");
    else if (a.startsWith("--home")) opts.home = val("--home");
    else if (a.startsWith("--project")) opts.projects.push(val("--project"));
    else if (a.startsWith("--worktrees")) opts.worktrees = val("--worktrees");
    else if (a === "--help" || a === "-h") {
      io("usage: constance-uninstall.mjs [--scope reset|uninstall] [--dry-run|--yes] [--home DIR] [--project DIR]... [--worktrees DIR] [--keep-settings]");
      return 0;
    } else { io(`unknown argument: ${a}`); return 2; }
  }
  if (!SCOPES.includes(opts.scope)) { io(`scope must be one of ${SCOPES.join(", ")}`); return 2; }
  const home = path.resolve(opts.home || process.env.HOME || os.homedir());
  const p = plan({ home, projects: opts.projects, keepSettings: opts.keepSettings, scope: opts.scope, worktrees: opts.worktrees });
  for (const k of p.keep) io(`keep ${k.path} (${k.why})`);
  for (const line of run(p, { dryRun: opts.dryRun })) io(line);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  process.exit(main());
}
