// constance-pluginwarn.test.mjs — goals pointing at the live plugin folder are
// found and warned about, never started (job 1564). Driven through the real
// code paths on a fake HOME under a makeScratchDir root:
//
//   (a) pluginDirGoals() (bin/constance-pluginwarn.mjs) scans every instance's
//       state dir — the saved goal in jobs.json while it runs or pauses, and
//       every goal-queue.json entry — and returns only the plugin-folder ones;
//   (b) `node constance.mjs plugin-dir-goals --json` answers the same rows
//       through the real dispatch (it fails without the command);
//   (c) the real JS bodies extracted from PanelPickersLogic.qml — isPluginFolder,
//       recentRepoList, folderCandidates, startFolderRepos, hiddenFolderRepos,
//       ensureVisibleStartFolder — never offer the plugin folder, while an
//       ordinary project folder still is;
//   (d) PanelConstance.qml wires the warning line to the command and hides the
//       Start button when the picked folder is the plugin folder.
//
// Everything lives under the scratch root and is removed afterwards; the real
// HOME is never touched. Run: node bin/constance-pluginwarn.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeScratchDir, insidePluginsDir } from "./scratch-root.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.join(here, "..");
const CLI = path.join(here, "constance.mjs");

const scratch = makeScratchDir("constance-pluginwarn-");
assert.ok(scratch, "no writable scratch dir");
assert.equal(insidePluginsDir(scratch), false, "scratch root must not look like a plugins dir");

const fakeHome = path.join(scratch, "home");
const pluginDir = path.join(fakeHome, ".config", "omarchy", "plugins", "x");
const otherPlugin = path.join(fakeHome, ".config", "omarchy", "plugins", "y");
const repo = path.join(scratch, "repo");
const checkout = path.join(scratch, "checkout");   // the plugin running from a checkout, not a plugins dir
for (const d of [pluginDir, otherPlugin, repo, checkout]) fs.mkdirSync(d, { recursive: true });
assert.equal(insidePluginsDir(pluginDir), true, "the fake plugin dir must be recognized");
assert.equal(insidePluginsDir(repo), false, "the ordinary repo must not be refused");

// Instance state dirs under the fake HOME (XDG_STATE_HOME unset, per the brief):
// A is the base constance dir, B/C the -b/-c siblings (constance-instances.mjs).
const base = path.join(fakeHome, ".local", "state", "omarchy", "agent-usage-tabs", "constance");
const dirs = { A: base, B: `${base}-b`, C: `${base}-c` };
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
const writeJobs = (id, goal) => fs.writeFileSync(path.join(dirs[id], "jobs.json"), JSON.stringify({ goal, jobs: [], next: 1 }));
const writeQueue = (id, goals) => fs.writeFileSync(path.join(dirs[id], "goal-queue.json"), JSON.stringify({ goals, paused: "" }));

writeJobs("A", { id: "gA", text: "ordinary running goal", dir: repo, status: "running" });
writeQueue("A", [{ id: "qA1", text: "ordinary queued goal", dir: repo, addedAt: 1 }]);

writeJobs("B", { id: "gB", text: "goal on the plugin folder", dir: pluginDir, status: "running" });
writeQueue("B", [
  { id: "qB1", text: "queued on the plugin folder", dir: pluginDir, addedAt: 1 },
  { id: "qB2", text: "queued on a real repo", dir: repo, addedAt: 2 },
]);

// A finished goal is history — it can't start anything, so it is not flagged.
writeJobs("C", { id: "gC", text: "old finished goal", dir: pluginDir, status: "done" });
writeQueue("C", [{ id: "qC1", text: "queued on the plugin folder, needs approval", dir: pluginDir, addedAt: 1, needsApproval: true }]);

const savedHome = process.env.HOME;
const savedXdg = process.env.XDG_STATE_HOME;
process.env.HOME = fakeHome;
delete process.env.XDG_STATE_HOME;

try {
  // ---- (a) the module, through pluginDirGoals() itself
  const { pluginDirGoals } = await import("./constance-pluginwarn.mjs");
  const rows = pluginDirGoals();
  const keys = rows.map((r) => `${r.instance}:${r.kind}:${r.id}`).sort();
  assert.deepEqual(keys, ["B:goal:gB", "B:queue:qB1", "C:queue:qC1"], `unexpected rows: ${JSON.stringify(rows)}`);
  const gB = rows.find((r) => r.id === "gB");
  assert.equal(gB.instance, "B");
  assert.equal(gB.kind, "goal");
  assert.equal(gB.dir, pluginDir);
  assert.equal(gB.status, "running");
  const qC = rows.find((r) => r.id === "qC1");
  assert.equal(qC.instance, "C");
  assert.equal(qC.kind, "queue");
  assert.equal(qC.needsApproval, true, "needsApproval survives on the row");
  assert.ok(!rows.some((r) => r.dir === repo), "an ordinary project folder is never flagged");
  assert.ok(!rows.some((r) => r.id === "gC"), "a finished goal on the plugin folder is history, not flagged");

  // ---- (b) the real CLI: `node constance.mjs plugin-dir-goals --json`
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("CONSTANCE_")) delete env[k];
  delete env.XDG_STATE_HOME;
  const r = spawnSync(process.execPath, [CLI, "plugin-dir-goals", "--json"], { env, encoding: "utf8", timeout: 60e3 });
  assert.equal(r.status, 0, `plugin-dir-goals failed: ${r.stderr}${r.stdout}`);
  const cliRows = JSON.parse(r.stdout);
  assert.deepEqual(cliRows.map((x) => `${x.instance}:${x.kind}:${x.id}`).sort(), keys, "the CLI answers the same rows");

  // The module's own CLI (what the panel's Process runs) answers the same rows.
  const r2 = spawnSync(process.execPath, [path.join(here, "constance-pluginwarn.mjs"), "--json"], { env, encoding: "utf8", timeout: 60e3 });
  assert.equal(r2.status, 0, `constance-pluginwarn.mjs failed: ${r2.stderr}${r2.stdout}`);
  assert.deepEqual(JSON.parse(r2.stdout).map((x) => `${x.instance}:${x.kind}:${x.id}`).sort(), keys,
    "constance-pluginwarn.mjs --json answers the same rows");

  // ---- (c) the real QML function bodies out of PanelPickersLogic.qml
  const logicSrc = fs.readFileSync(path.join(pluginRoot, "PanelPickersLogic.qml"), "utf8");

  // Blank comments (and string literals) to spaces, preserving length and
  // newlines, so brace matching only sees real code. Same approach as
  // panel-pickers-logic.test.mjs.
  function mask(src) {
    const out = src.split("");
    const blank = (i) => { if (out[i] !== "\n") out[i] = " "; };
    let i = 0;
    while (i < src.length) {
      const c = src[i], d = src[i + 1];
      if (c === "/" && d === "/") {
        while (i < src.length && src[i] !== "\n") { blank(i); i++; }
      } else if (c === "/" && d === "*") {
        blank(i); blank(i + 1); i += 2;
        while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) { blank(i); i++; }
        if (i < src.length) { blank(i); blank(i + 1); i += 2; }
      } else if (c === '"' || c === "'") {
        const q = c;
        blank(i); i++;
        while (i < src.length && src[i] !== q) {
          if (src[i] === "\\") { blank(i); if (i + 1 < src.length) blank(i + 1); i += 2; continue; }
          blank(i); i++;
        }
        if (i < src.length) { blank(i); i++; }
      } else i++;
    }
    return out.join("");
  }
  function functionSource(masked, src, name) {
    const at = masked.search(new RegExp("function " + name + "\\b"));
    assert.ok(at >= 0, `function ${name} exists in PanelPickersLogic.qml`);
    const open = masked.indexOf("{", at);
    let depth = 0, close = -1;
    for (let i = open; i < masked.length; i++) {
      if (masked[i] === "{") depth++;
      else if (masked[i] === "}") { depth--; if (depth === 0) { close = i; break; } }
    }
    assert.ok(close > open, `function ${name} has a body`);
    return src.slice(at, close + 1);
  }
  const masked = mask(logicSrc);
  const names = ["isPluginFolder", "recentRepoList", "pickerScanEntries", "isConstanceWorktree", "folderManualHidden", "folderDefaultHidden",
    "folderEntryVisible", "folderActivityByPath", "folderCandidates", "startFolderRepos", "hiddenFolderRepos", "ensureVisibleStartFolder"];
  const bodies = names.map((n) => functionSource(masked, logicSrc, n)).join("\n");
  // `with (ctx)` puts every QML property the bodies name (squadRepos, squadRepo,
  // folderPickerEntries, root, ...) on one mutable scope object.
  const rawScan = {
    folders: [
      { folder: pluginDir, keep: true, pinned: true, project: true, activity: Date.now() },
      { folder: otherPlugin, hiddenAt: Date.now(), activity: 1 },
      { folder: repo, project: true, activity: Date.now() },
      { folder: "/var/tmp/constance-worktrees/job-9", pinned: true, project: true, activity: Date.now() },
    ],
  };
  const makeCtx = (pluginDirForRoot) => ({
    root: { pluginDir: pluginDirForRoot, home: fakeHome, folderRestored: [] },
    squadRepos: [pluginDir, otherPlugin, repo, "/var/tmp/constance-worktrees/job-9", checkout],
    squadRepo: pluginDir,
    squadNewName: "",
    agentHereOpen: true,
    folderUsageRecords: [],
    folderUsageRefreshedAt: 0,
    folderPins: [],
    hiddenFolderTimes: {},
    folderPickerByFolder: {},
    folderPickerReady: true,
    folderPickerEntries: [],
  });
  const makeFns = (pluginDirForRoot) => {
    const ctx = makeCtx(pluginDirForRoot);
    const fns = new Function("ctx", `with (ctx) {\n${bodies}\nreturn { isPluginFolder, recentRepoList, pickerScanEntries, folderCandidates, startFolderRepos, hiddenFolderRepos, ensureVisibleStartFolder };\n}`)(ctx);
    // The scan ingest is the real path: folderPickerEntries comes out of
    // pickerScanEntries, so plugin folders never reach the lists at all.
    const scanned = fns.pickerScanEntries(rawScan);
    ctx.folderPickerEntries = scanned.entries;
    ctx.folderPickerByFolder = scanned.byFolder;
    return { fns, ctx };
  };

  // Installed plugin: the plugins-dir rule catches every plugin folder.
  {
    const { fns, ctx } = makeFns(pluginDir);
    for (const p of [pluginDir, `${pluginDir}/sub`, otherPlugin, `${fakeHome}/.config/omarchy/plugins`])
      assert.equal(fns.isPluginFolder(p), true, `isPluginFolder(${p})`);
    for (const p of [repo, checkout, fakeHome, "/var/tmp/constance-worktrees/job-9", "/var/tmp/constance-worktreesx"])
      assert.equal(fns.isPluginFolder(p), false, `isPluginFolder(${p}) must stay false`);

    // list-repos.sh output: the plugin folder never enters squadRepos.
    const list = fns.recentRepoList(`${pluginDir}\n ${repo} \n\n${otherPlugin}\n`);
    assert.deepEqual(list, [repo], "recentRepoList drops plugin folders, keeps the repo");

    // The scan candidates never include a plugin folder.
    const candidates = fns.folderCandidates();
    assert.ok(candidates.includes(repo), "folderCandidates keeps the ordinary repo");
    for (const p of [pluginDir, otherPlugin, "/var/tmp/constance-worktrees/job-9"])
      assert.ok(!candidates.includes(p), `folderCandidates drops ${p}`);

    // The scan ingest drops plugin folders even when the scan kept+pinned them.
    const entryFolders = ctx.folderPickerEntries.map((e) => e.folder);
    assert.ok(entryFolders.includes(repo), "pickerScanEntries keeps the ordinary repo");
    assert.ok(entryFolders.includes("/var/tmp/constance-worktrees/job-9"), "pickerScanEntries keeps the worktree entry (visibility rules handle it)");
    for (const p of [pluginDir, otherPlugin])
      assert.ok(!entryFolders.includes(p), `pickerScanEntries drops ${p}`);
    assert.ok(!ctx.folderPickerByFolder[pluginDir], "plugin folder is not in folderPickerByFolder");

    // startFolderRepos / hiddenFolderRepos never offer one either.
    assert.deepEqual(fns.startFolderRepos(), [repo], "startFolderRepos offers only the ordinary repo");
    assert.deepEqual(fns.hiddenFolderRepos(), [], "hiddenFolderRepos offers nothing plugin-related");

    // A stale plugin-folder squadRepo is cleared, then a visible folder picked.
    fns.ensureVisibleStartFolder();
    assert.equal(ctx.squadRepo, repo, "ensureVisibleStartFolder replaces a plugin-folder pick");
  }

  // Plugin running from a checkout (not under a plugins dir): the checkout
  // itself is still refused; an unrelated repo beside it is not.
  {
    const { fns } = makeFns(checkout);
    assert.equal(fns.isPluginFolder(checkout), true, "the plugin dir itself is refused");
    assert.equal(fns.isPluginFolder(`${checkout}/bin`), true, "inside the plugin dir is refused");
    assert.equal(fns.isPluginFolder(repo), false, "a sibling repo is fine");
    assert.equal(fns.isPluginFolder(pluginDir), true, "the generic plugins-dir rule still applies");
  }

  // ---- (d) PanelConstance.qml wires the warning and the no-start rule
  const panelSrc = fs.readFileSync(path.join(pluginRoot, "PanelConstance.qml"), "utf8");
  assert.match(panelSrc, /constance-pluginwarn\.mjs",\s*"--json"/, "PanelConstance runs constance-pluginwarn.mjs --json");
  assert.match(panelSrc, /points at the plugin folder; it won't start\. Pick a project folder\./,
    "the calm warning line exists");
  assert.match(panelSrc, /!constancePanel\.pickedFolderIsPlugin\(\)/, "the Start button hides for a plugin-folder pick");
} finally {
  if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
  if (savedXdg === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = savedXdg;
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log("constance-pluginwarn: ok");
