// constance-releasecheck.mjs — `C release-check [--json]`: a read-only answer
// to "is constance-next ready to install into the live plugin folder?". It
// never installs, never fetches and never writes to either repo: every git
// call is a safeGit (bin/constance-git.mjs) read — rev-parse, rev-list,
// cat-file, status --porcelain and show — so a planted config or hook can't
// run anything on the host.
//
// releaseCheck({ live, work, branch, env }) compares:
//   live  — the installed plugin folder (default
//           $HOME/.config/omarchy/plugins/spaceman.agent-usage-tabs,
//           env CONSTANCE_RELEASE_LIVE)
//   work  — the Constance work checkout (default $HOME/constance-work,
//           env CONSTANCE_RELEASE_WORK)
//   branch— the branch to install (default constance-next,
//           env CONSTANCE_RELEASE_BRANCH)
//
// It returns one report object:
//   { ahead, behind, workVersion, liveVersion, dirty, blocked, diverged,
//     command, line, checked }
// `ahead` is how many commits `branch` is ahead of live's HEAD, `behind` how
// many commits live has that the branch lacks (either null when the two repos
// share no objects to compare). `dirty` lists live's tracked modifications;
// `blocked` is true when any exist (a dirty live folder blocks a
// fast-forward). `command` is the exact safe install command — printed, never
// run. `line` is the one-line summary; `checked` is false for the calm
// one-line statuses (missing folder, not a repo, no such branch) where the
// other fields carry no meaning.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { safeGit, trackedDirty } from "./constance-git.mjs";

const PLUGIN_DIR = path.join(".config", "omarchy", "plugins", "spaceman.agent-usage-tabs");

const gitOut = (dir, args) => {
  const r = safeGit(dir, args);
  return r.status === 0 ? String(r.stdout || "").trim() : null;
};
const revCount = (dir, args) => {
  const n = gitOut(dir, args);
  return n === null ? null : Number(n);
};

// version out of a manifest.json text; null when absent or unparsable.
const manifestVersion = (text) => {
  try { const v = JSON.parse(text).version; return typeof v === "string" && v ? v : null; }
  catch { return null; }
};

const readJson = (file) => {
  try { return fs.readFileSync(file, "utf8"); } catch { return null; }
};

export function releaseCheck({ live, work, branch, env = process.env } = {}) {
  const home = env.HOME || os.homedir();
  live = live || env.CONSTANCE_RELEASE_LIVE || path.join(home, PLUGIN_DIR);
  work = work || env.CONSTANCE_RELEASE_WORK || path.join(home, "constance-work");
  branch = branch || env.CONSTANCE_RELEASE_BRANCH || "constance-next";
  live = path.resolve(live);
  work = path.resolve(work);

  const report = {
    ahead: null, behind: null,
    workVersion: null, liveVersion: null,
    dirty: [], blocked: false, diverged: false,
    command: `git -C ${live} pull --ff-only ${work} ${branch}`,
    line: "", checked: false,
  };
  const calm = (line) => { report.line = line; return report; };

  // Live folder: must exist and be a git repo with a HEAD.
  if (!fs.existsSync(live)) return calm(`Live folder not found: ${live}`);
  const liveHead = gitOut(live, ["rev-parse", "--verify", "HEAD^{commit}"]);
  if (!liveHead) return calm(`Live folder is not a git repo (or has no commits): ${live}`);

  // Work checkout: must be a repo where the branch resolves.
  if (!fs.existsSync(work)) return calm(`Work checkout not found: ${work}`);
  const workHead = gitOut(work, ["rev-parse", "--verify", `${branch}^{commit}`]);
  if (!workHead) return calm(`Work checkout has no branch ${branch}: ${work}`);

  // Versions: the branch's manifest.json in work, the live folder's file.
  report.workVersion = manifestVersion(gitOut(work, ["show", `${branch}:manifest.json`]) || "");
  report.liveVersion = manifestVersion(readJson(path.join(live, "manifest.json")) || gitOut(live, ["show", "HEAD:manifest.json"]) || "");

  // Compare. Neither repo is guaranteed to hold the other's unique commits
  // (live may have unpushed commits, the branch may be unpushed in work), so
  // count in whichever repo can see both heads; if neither can, report
  // diverged with unknown counts.
  const workSeesLive = safeGit(work, ["cat-file", "-e", `${liveHead}^{commit}`]).status === 0;
  const liveSeesWork = safeGit(live, ["cat-file", "-e", `${workHead}^{commit}`]).status === 0;
  const cmpDir = workSeesLive ? work : liveSeesWork ? live : null;
  if (cmpDir) {
    report.ahead = revCount(cmpDir, ["rev-list", "--count", `${liveHead}..${workHead}`]);
    report.behind = revCount(cmpDir, ["rev-list", "--count", `${workHead}..${liveHead}`]);
    // live HEAD is an ancestor of the branch exactly when live has no commits
    // the branch lacks — that is the fast-forward case.
    report.diverged = (report.behind ?? 0) > 0;
  } else {
    report.diverged = true;
  }

  report.dirty = trackedDirty(live, env) || [];
  report.blocked = report.dirty.length > 0;
  report.checked = true;

  const wv = report.workVersion || branch;
  const lv = report.liveVersion || "?";
  if (report.ahead === null) {
    report.line = `${wv} diverged: live and work share no commits to compare`;
  } else if (report.diverged) {
    report.line = `${wv} diverged: live has ${report.behind} commit${report.behind === 1 ? "" : "s"} ${branch} lacks (${report.ahead} ahead)`;
  } else if (report.blocked) {
    report.line = `${wv} waiting: live folder has local changes`;
  } else if (report.ahead > 0) {
    report.line = `${wv} ready to install (${report.ahead} commit${report.ahead === 1 ? "" : "s"} ahead, live ${lv})`;
  } else {
    report.line = `Up to date (${lv})`;
  }
  return report;
}
