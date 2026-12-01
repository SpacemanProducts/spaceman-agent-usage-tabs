// Scratch folders for tests and benchmarks, never inside an Omarchy plugins
// folder. The shell's inotify watcher reloads every plugin on any write under
// ~/.config/omarchy/plugins/, so a test world there (a fake HOME, a kilo
// database, job logs) reloads the bar thousands of times a minute: on
// 2026-12-01 that flashed the bar, froze input and ended in a forced power-off
// that emptied shell.json. A checkout elsewhere (a Constance job folder, a
// clone) may still host the ignored `.cthome.*` fallback; the live plugin
// folder may not.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const isTmp = (p) => p === "/tmp" || p.startsWith("/tmp/");
const isUnder = (p, base) => { const rel = path.relative(base, p); return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)); };

// realpath of p, or of its nearest existing ancestor with the rest re-appended,
// so a path that doesn't exist yet still resolves through symlinks.
export function realish(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest); } catch {}
    const up = path.dirname(cur);
    if (up === cur) return path.resolve(p);
    rest.unshift(path.basename(cur));
    cur = up;
  }
}

function accountHome() {
  try { return os.userInfo().homedir; } catch { return ""; }
}

// Every plugins folder the shell might watch: the account's real home (tests
// fake $HOME), the current $HOME and $XDG_CONFIG_HOME.
export function pluginsDirs() {
  const dirs = new Set();
  for (const h of [accountHome(), process.env.HOME]) if (h) dirs.add(path.join(h, ".config", "omarchy", "plugins"));
  if (process.env.XDG_CONFIG_HOME) dirs.add(path.join(process.env.XDG_CONFIG_HOME, "omarchy", "plugins"));
  return [...dirs].map(realish);
}

export function insidePluginsDir(p) {
  const r = realish(p);
  if (/(^|\/)\.config\/omarchy\/plugins(\/|$)/.test(r)) return true;
  return pluginsDirs().some((d) => isUnder(r, d));
}

// Make a mkdtemp folder in the first usable base. A base is a directory string
// (using `prefix`) or { dir, prefix }. Bases inside a plugins folder are always
// skipped; with skipTmp, so is anything under /tmp (a worker sandbox's /tmp is
// its own job tmp, hidden from nested sandboxes). If no base works, falls back
// to os.tmpdir() when allowed (tmpFallback, and not under /tmp when skipTmp
// unless tmpFallback === "always"). Returns "" when nothing qualifies.
export function makeScratchDir(prefix, { bases, skipTmp = false, tmpFallback = true } = {}) {
  const list = bases || ["/var/tmp", path.join(os.homedir(), ".cache")];
  const tryBase = (dir, pre, allowTmp) => {
    if (!dir || !path.isAbsolute(dir)) return "";
    if (insidePluginsDir(dir)) return "";
    if (!allowTmp && isTmp(realish(dir))) return "";
    try { fs.mkdirSync(dir, { recursive: true }); } catch { return ""; }
    let cand = "";
    try { cand = fs.mkdtempSync(path.join(dir, pre)); } catch { return ""; }
    if (insidePluginsDir(cand) || (!allowTmp && isTmp(realish(cand)))) {
      fs.rmSync(cand, { recursive: true, force: true });
      return "";
    }
    return cand;
  };
  for (const b of list) {
    const dir = typeof b === "string" ? b : b && b.dir;
    const pre = typeof b === "string" ? prefix : (b.prefix || prefix);
    const got = tryBase(dir, pre, !skipTmp);
    if (got) return got;
  }
  if (tmpFallback) return tryBase(os.tmpdir(), prefix, !skipTmp || tmpFallback === "always");
  return "";
}
