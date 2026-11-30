// constance-statusview.mjs board.tiles (constance-tiles.mjs reached through the
// real statusPayload): the four top tiles on the status view — done, running,
// the lead's binding window and the rate tile — for a small plan with a
// 5-hour window, a large plan without one, and no readable lead windows.
// Everything runs against a mktemp fake HOME + XDG_STATE_HOME; the real home
// is untouched.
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
  try { fs.mkdirSync(base, { recursive: true }); root = fs.mkdtempSync(path.join(base, "constance-statusview-tiles-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-statusview-tiles-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");
const TABS = path.join(process.env.XDG_STATE_HOME, "omarchy/agent-usage-tabs");
fs.mkdirSync(TABS, { recursive: true });

const V = await import("./constance-statusview.mjs");
const { isLargePlan } = await import("./constance-tiles.mjs");
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const writeData = (agents) => fs.writeFileSync(path.join(TABS, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents }));

V.bindStatusDeps({ sweep() {}, fillSlots() {}, copiesView: () => [] });

// The four tiles the status view hands the panel: an id, a label, a value and
// a one-line hint, none of them the retired "copies" tile.
const checkTiles = (tiles) => {
  assert.ok(Array.isArray(tiles), "board.tiles is an array");
  assert.equal(tiles.length, 4, "board.tiles has four tiles");
  for (const t of tiles) {
    for (const k of ["id", "label", "value", "hint"]) {
      assert.equal(typeof t[k], "string", `tile ${t.id || "?"} ${k} is a string`);
      assert.ok(t[k].trim().length > 0, `tile ${t.id || "?"} ${k} is empty`);
    }
    assert.notEqual(t.label, "copies", "no tile is labelled copies");
  }
  return tiles;
};

const claude = ({ plan, limits }) => ({ id: "claude", name: "Claude", installed: true, signedIn: true, plan, limits });
const tilesOf = () => checkTiles(V.statusPayload().board.tiles);

try {
  // (a) Small plan with a 5-hour window: done, running, session, per 1%.
  const smallPlan = { priceUsdMonth: 20, windows: ["5h", "weekly"] };
  assert.equal(isLargePlan(smallPlan), false, "fixture plan reads as small by isLargePlan's own rule");
  writeData([claude({
    plan: smallPlan,
    limits: [
      { title: "Session", percent: 0.3, resetsAt: iso(2 * 3600e3) },
      { title: "Weekly", percent: 0.5, resetsAt: iso(3 * 86400e3) },
    ],
  })]);
  const small = tilesOf();
  assert.deepEqual(small.map((t) => t.label), ["done", "running", "session", "per 1%"]);
  assert.equal(small[2].value, "30%", "the 5-hour window binds first");

  // (b) Large plan by isLargePlan's own rule ($100+/month or windows with no
  // 5-hour kind) and no readable 5-hour window: the rate tile is
  // accepted/hour and the third tile is the window that binds first — the
  // weekly one, never "session".
  const largePlan = { priceUsdMonth: 200, windows: ["weekly", "monthly"] };
  assert.equal(isLargePlan(largePlan), true, "fixture plan reads as large by isLargePlan's own rule");
  writeData([claude({
    plan: largePlan,
    limits: [{ title: "Weekly", percent: 0.4, resetsAt: iso(3 * 86400e3) }],
  })]);
  const large = tilesOf();
  assert.equal(large[3].label, "accepted/hour", "large plan swaps the rate tile");
  assert.equal(large[2].label, "weekly", "the binding window is the weekly one");
  assert.notEqual(large[2].label, "session");
  assert.equal(large[2].value, "40%");

  // (c) No readable lead windows: the third tile says "unknown" and its hint
  // says why.
  writeData([claude({
    plan: smallPlan,
    limits: [{ title: "Session" }, { title: "Weekly" }],
  })]);
  const none = tilesOf();
  assert.equal(none[2].value, "unknown");
  assert.match(none[2].hint, /can't be read/i, "the hint says why the window is unknown");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-statusview.tiles: tests passed");
