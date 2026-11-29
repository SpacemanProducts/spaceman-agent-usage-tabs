// constance-statusview.mjs board error fields: board.tilesError and
// board.scorecard.sparePlanError are always present on the payload — null
// when the guarded block ran clean, { error: msg } when it caught. Reached
// through statusPayload() with bound hooks, same fake HOME + XDG_STATE_HOME
// fixture as constance-statusview.tiles.test.mjs; the real home is untouched.
// The catches can't be forced through file state (every input is already
// sanitized upstream), so this covers the healthy path only.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Same scratch-root order as constance-statusview.test.mjs: /var/tmp first,
// then /run, then ~/.cache, then os.tmpdir() — some sandboxes show the
// earlier ones read-only.
let root = "";
for (const base of ["/var/tmp", "/run", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-statusview-errors-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-statusview-errors-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");
const TABS = path.join(process.env.XDG_STATE_HOME, "omarchy/agent-usage-tabs");
fs.mkdirSync(TABS, { recursive: true });
const writeData = (agents) => fs.writeFileSync(path.join(TABS, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents }));
writeData([]);

const V = await import("./constance-statusview.mjs");
const { store } = await import("./constance-ctx.mjs");
const iso = (ms) => new Date(Date.now() + ms).toISOString();

V.bindStatusDeps({ sweep() {}, fillSlots() {}, copiesView: () => [] });
const writeJobs = (d) => fs.writeFileSync(store.file, JSON.stringify(d));

// Both error fields exist on the board and are null on a healthy payload.
const checkErrors = () => {
  const p = V.statusPayload();
  assert.ok(p.board && typeof p.board === "object", "board missing");
  assert.ok("tilesError" in p.board, "board.tilesError missing");
  assert.equal(p.board.tilesError, null, "tilesError set on a healthy fixture");
  const sc = p.board.scorecard;
  assert.ok(sc && typeof sc === "object", "board.scorecard missing");
  assert.ok("sparePlanError" in sc, "board.scorecard.sparePlanError missing");
  assert.equal(sc.sparePlanError, null, "sparePlanError set on a healthy fixture");
};

try {
  // (a) Empty state: no goal, so the spare plan's `dir` is unset and only
  // the field's presence is exercised.
  writeJobs({ goal: null, jobs: [] });
  checkErrors();

  // (b) A running goal with a backlog: sparePlan() really runs inside the
  // try (use-it-or-lose-it defaults on, dir is set) and still reports clean.
  const proj = path.join(root, "proj");
  fs.mkdirSync(path.join(proj, ".constance"), { recursive: true });
  fs.writeFileSync(path.join(proj, ".constance", "backlog.md"),
    "# Backlog\n- [ ] task: tidy the parser\n");
  writeData([{ id: "claude", name: "Claude", installed: true, signedIn: true,
    plan: { priceUsdMonth: 20, windows: ["5h", "weekly"] },
    limits: [
      { title: "Session", percent: 0.2, resetsAt: iso(2 * 3600e3) },
      { title: "Weekly", percent: 0.3, resetsAt: iso(3 * 86400e3) },
    ] }]);
  writeJobs({
    goal: { id: "g1", text: "1. do it", status: "running", dir: proj, startedAt: Date.now() - 60e3 },
    jobs: [{ id: 1, goal: "g1", agent: "devin", status: "accepted", task: "a", files: ["a.js"],
      startedAt: Date.now() - 50e3, finishedAt: Date.now() - 40e3, tokens: { n: 5000 } }],
    next: 2,
  });
  checkErrors();

  console.log("not covered: forced failure");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-statusview.errors: tests passed");
