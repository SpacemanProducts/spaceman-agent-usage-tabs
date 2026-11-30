import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { routeJob, planIsLarge } from "./constance-planroute.mjs";

// E2E routing for an Antigravity Ultra user, driven by the REAL
// model-catalog.json at the repo root — no inline catalog, so the test
// fails if the catalog and the router drift apart.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(readFileSync(join(root, "model-catalog.json"), "utf8"));

const agy = catalog.agents.antigravity;
const agyNames = agy.models.map((m) => m.name);
const routinePref = agy.preference.routine;           // ["Gemini 4 Hydrogen", ...]
const ROUTINE_MODEL = routinePref.includes("Gemini 4 Hydrogen") ? "Gemini 4 Hydrogen" : routinePref[0];
const HARD_MODEL = agy.preference.hard[0];            // "Claude Sonnet 5.5"

const now = Date.UTC(2026, 10, 29, 12);
const iso = (ms) => new Date(ms).toISOString();
const H = 3600e3;

const lead = {
  agent: "antigravity",
  model: "Claude Opus 5.5 (thinking)",
  plan: { id: "ultra-20x", priceUsdMonth: 200 },
};
const freeAgents = [{ agent: "devin", free: true, slotsFree: 3 }];
const live = { antigravity: [...agyNames], devin: ["swe-2-flash-medium"] };

// Pool ids come from the catalog itself (claude-gpt, gemini); window and
// used are the test's knobs.
const pools = (used) => [
  { agent: "antigravity", pool: "claude-gpt", window: "weekly", used, resetsAt: iso(now + 72 * H) },
  { agent: "antigravity", pool: "gemini", window: "weekly", used, resetsAt: iso(now + 72 * H) },
];
const ctx = (over = {}) => ({
  lead, pools: pools(0.1), catalog, freeAgents, live, reserve: 0.2, now, ...over,
});

const results = [];
const route = (task, c) => { const r = routeJob(task, c, now); results.push(r); return r; };

// 1. plan and review never leave the lead agent/model, whatever the pools say.
for (const kind of ["plan", "review"]) {
  const r = route({ kind, files: [] }, ctx({ pools: pools(0.95) }));
  assert.equal(r.agent, "antigravity", kind);
  assert.equal(r.model, lead.model, kind);
}

// 2. routine takes the catalog's routine preference on the lead agent when
// its pool has room.
{
  const r = route({ kind: "routine", files: [] }, ctx());
  assert.equal(r.agent, "antigravity");
  assert.equal(r.model, ROUTINE_MODEL);
}

// 3. hard takes the catalog's hard preference the same way.
{
  const r = route({ kind: "hard", files: [] }, ctx());
  assert.equal(r.agent, "antigravity");
  assert.equal(r.model, HARD_MODEL);
}

// 4. Every worker pool at 90% (over the 0.2 reserve) sends routine to the
// free agent, and the why names the pool/reserve, not a guess.
{
  const r = route({ kind: "routine", files: [] }, ctx({ pools: pools(0.9) }));
  assert.equal(r.agent, "devin");
  assert.match(r.why, /reserve|pool/i);
}

// 5. A plan whose pools only report weekly windows still routes routine to
// antigravity — no 5-hour window is assumed.
{
  const weeklyOnly = pools(0.1); // every row above is window:"weekly"
  assert.ok(weeklyOnly.every((p) => p.window === "weekly"));
  const r = route({ kind: "routine", files: [] }, ctx({ pools: weeklyOnly }));
  assert.equal(r.agent, "antigravity");
  assert.equal(r.model, ROUTINE_MODEL);
}

// 6. A model missing from the live list is never picked.
{
  const noHydrogen = live.antigravity.filter((n) => n !== "Gemini 4 Hydrogen");
  const r = route({ kind: "routine", files: [] }, ctx({ live: { ...live, antigravity: noHydrogen } }));
  assert.notEqual(r.model, "Gemini 4 Hydrogen");
  assert.ok(r.agent === "antigravity" || r.agent === "devin");
  if (r.agent === "antigravity") assert.ok(noHydrogen.includes(r.model), "picked model must be live");
}

// 7. A Claude Pro user is unchanged: not a large plan, routine goes to the
// free agent, never back to claude.
{
  const claudeLead = { agent: "claude", model: "Opus 5.5", plan: { id: "pro", priceUsdMonth: 20 } };
  assert.equal(planIsLarge(claudeLead.plan), false);
  const r = route({ kind: "routine", files: [] }, ctx({ lead: claudeLead }));
  assert.equal(r.agent, "devin");
  assert.notEqual(r.agent, "claude");
}

// 8. Every answer carries a non-empty why.
for (const r of results) assert.ok(typeof r.why === "string" && r.why.trim().length > 0, JSON.stringify(r));

console.log("e2e-plan-route: tests passed");
