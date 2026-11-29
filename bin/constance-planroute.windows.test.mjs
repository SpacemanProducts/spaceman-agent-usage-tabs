import assert from "node:assert/strict";
import { routeJob, planIsLarge, DEFAULT_RESERVE } from "./constance-planroute.mjs";

// Window-routing tests for routeJob: plans paced on weekly / monthly /
// credits windows must work with NO 5-hour window anywhere in the input,
// reserves must be honored per pool, and unreadable pools must come back as
// "unknown" with a reason — never a guessed number.

const now = Date.UTC(2026, 10, 29, 12);
const H = 3600e3;
const D = 24 * H;
const iso = (ms) => new Date(ms).toISOString();

// Lead agent "copilot" on a monthly-credits plan: its models sit on two
// worker pools ("Credits" and "Chat") plus the pool her own brain model
// draws from. No 5-hour window exists anywhere in this file's fixtures.
const catalog = {
  agents: {
    copilot: {
      models: [
        { name: "gpt-5-codex", pool: "Codex", tier: 3 },
        { name: "gpt-5-mini", pool: "Codex", tier: 2 },
        { name: "claude-sonnet-4.5", pool: "Chat", tier: 2 },
        { name: "gpt-4.1", pool: "Chat", tier: 1 },
      ],
      preference: { lead: "gpt-5-codex", hard: "gpt-5-mini", routine: "gpt-4.1" },
    },
    devin: {
      models: [{ name: "swe-2-flash-medium", pool: "free", tier: 1 }],
      preference: { routine: "swe-2-flash-medium" },
    },
  },
};

const live = {
  copilot: ["gpt-5-codex", "gpt-5-mini", "claude-sonnet-4.5", "gpt-4.1"],
  devin: ["swe-2-flash-medium"],
};
const freeDevin = [{ agent: "devin", free: true, slotsFree: 4 }];

const ctx = (over = {}) => ({
  lead: { agent: "copilot", model: "gpt-5-codex", plan: { id: "Copilot Max", large: true, monthlyCredits: 20000 } },
  pools: [],
  catalog,
  freeAgents: freeDevin,
  live,
  reserve: DEFAULT_RESERVE,
  now,
  ...over,
});

// Case 1: a plan whose ONLY window is weekly. The weekly reading alone must
// decide usability — routine work routes to the lead's cheap routine model
// when the weekly window has room, and the why names "weekly", never 5h.
{
  const c = ctx({
    pools: [
      { agent: "copilot", pool: "Codex", window: "weekly", used: 0.3, resetsAt: iso(now + 3 * D) },
      { agent: "copilot", pool: "Chat", window: "weekly", used: 0.2, resetsAt: iso(now + 3 * D) },
    ],
  });
  const r = routeJob({ kind: "routine", files: [] }, c, now);
  assert.equal(r.agent, "copilot", `weekly-only plan should keep routine work on the lead agent, got ${JSON.stringify(r)}`);
  assert.equal(r.model, "gpt-4.1");
  assert.match(r.why, /weekly/, `why must name the weekly window, got: ${r.why}`);
  assert.doesNotMatch(r.why, /5\s*h|5-hour|5 hour/i, `why invented a 5-hour figure: ${r.why}`);

  const h = routeJob({ kind: "hard", files: [] }, c, now);
  assert.equal(h.agent, "copilot");
  assert.equal(h.model, "gpt-5-mini");
  assert.match(h.why, /weekly/);
}

// Case 1b: same weekly-only plan, but the weekly window is past the reserve
// cap — the lead agent must not take the job; it falls to a free agent and
// the why still says "weekly", never a 5-hour window.
{
  const c = ctx({
    pools: [
      { agent: "copilot", pool: "Codex", window: "weekly", used: 0.95, resetsAt: iso(now + 3 * D) },
      { agent: "copilot", pool: "Chat", window: "weekly", used: 0.95, resetsAt: iso(now + 3 * D) },
    ],
  });
  const r = routeJob({ kind: "routine", files: [] }, c, now);
  assert.equal(r.agent, "devin", `over-reserve weekly pools should push work to the free agent, got ${JSON.stringify(r)}`);
  assert.match(r.why, /weekly/);
  assert.doesNotMatch(r.why, /5\s*h|5-hour|5 hour/i);
}

// Case 2: a monthly-credits plan (Copilot Max style: 20000 AI credits a
// month). Windows reported as "monthly"/"credits" pace the pools; a credits
// reading at 50% of 20000 is fine, and nothing may mention 5h.
{
  const c = ctx({
    pools: [
      { agent: "copilot", pool: "Codex", window: "monthly", used: 0.4, resetsAt: iso(now + 30 * D) },
      { agent: "copilot", pool: "Chat", window: "credits", used: 0.5, resetsAt: iso(now + 30 * D) },
    ],
  });
  const r = routeJob({ kind: "hard", files: [] }, c, now);
  assert.equal(r.agent, "copilot");
  assert.equal(r.model, "gpt-5-mini");
  assert.match(r.why, /monthly|credits/, `why must name the monthly/credits window, got: ${r.why}`);
  assert.doesNotMatch(r.why, /5\s*h|5-hour|5 hour/i);
}

// Case 3: two pools, one near its reserve. "Codex" at 0.79 used (cap 0.8) is
// over the line for workers; "Chat" has room — routine work must land on a
// Chat-pool model, and the why names the pool that decided.
{
  const c = ctx({
    pools: [
      { agent: "copilot", pool: "Codex", window: "weekly", used: 0.79, resetsAt: iso(now + 3 * D) },
      { agent: "copilot", pool: "Chat", window: "weekly", used: 0.1, resetsAt: iso(now + 3 * D) },
    ],
  });
  const r = routeJob({ kind: "routine", files: [] }, c, now);
  assert.equal(r.agent, "copilot");
  assert.equal(r.pool, "Chat", `work should go to the pool with room, got pool ${r.pool} (${r.model})`);
  assert.ok(["gpt-4.1", "claude-sonnet-4.5"].includes(r.model), `expected a Chat-pool model, got ${r.model}`);
}

// Case 3b: same idea with the lead's OWN pool near reserve. The lead model
// "gpt-5-codex" draws from "Codex", so workers get a tighter cap there
// (1 - 2*reserve = 0.6). At 0.5 used Codex is fine for the brain but closed
// to workers; routine must take the Chat pool instead.
{
  const c = ctx({
    pools: [
      { agent: "copilot", pool: "Codex", window: "weekly", used: 0.5, resetsAt: iso(now + 3 * D) },
      { agent: "copilot", pool: "Chat", window: "weekly", used: 0.1, resetsAt: iso(now + 3 * D) },
    ],
  });
  const r = routeJob({ kind: "routine", files: [] }, c, now);
  assert.equal(r.agent, "copilot");
  assert.equal(r.pool, "Chat", `lead pool at 0.5 should be brain-only, workers should use Chat, got ${r.pool}`);
}

// Case 4: a pool with no reading gives "unknown" with a why, never a guess.
// (a) No pools reported at all and no free slot: the answer is agent:null
// with a plain reason. (b) A free agent with no live list gets model
// "unknown" rather than an invented name.
{
  const c = ctx({ freeAgents: [] });
  const r = routeJob({ kind: "routine", files: [] }, c, now);
  assert.equal(r.agent, null);
  assert.equal(typeof r.why, "string");
  assert.ok(r.why.length > 0, "an unroutable job must still say why");
  assert.doesNotMatch(r.why, /5\s*h|5-hour|5 hour/i);

  const c2 = ctx({
    pools: [
      { agent: "copilot", pool: "Codex", window: "weekly", used: 0.95, resetsAt: iso(now + 3 * D) },
      { agent: "copilot", pool: "Chat", window: "weekly", used: 0.95, resetsAt: iso(now + 3 * D) },
    ],
    live: { copilot: live.copilot },   // devin has no live list
  });
  const r2 = routeJob({ kind: "routine", files: [] }, c2, now);
  assert.equal(r2.agent, "devin");
  assert.equal(r2.model, "unknown", `no live list must yield model "unknown", got ${r2.model}`);
  assert.equal(typeof r2.why, "string");
  assert.doesNotMatch(r2.why, /5\s*h|5-hour|5 hour/i);
}

// Case 5: a window reading that can't be trusted (no `used` at all) marks
// the pool unusable and the job goes elsewhere — the why reports the
// readable window, never a fabricated figure.
{
  const c = ctx({
    pools: [
      { agent: "copilot", pool: "Codex", window: "weekly", resetsAt: iso(now + 3 * D) },
      { agent: "copilot", pool: "Chat", window: "monthly", used: 0.2, resetsAt: iso(now + 30 * D) },
    ],
  });
  const r = routeJob({ kind: "hard", files: [] }, c, now);
  assert.equal(r.agent, "copilot");
  assert.equal(r.pool, "Chat", `unreadable Codex pool should not be used, got ${r.pool}`);
  assert.match(r.why, /monthly/);
  assert.doesNotMatch(r.why, /5\s*h|5-hour|5 hour/i);
}

// Case 6: planIsLarge must not invent a large plan from credit counts alone
// — 20000 monthly credits without a price/flag is not a large plan, and the
// weekly/monthly windows still pace whoever does the work.
{
  assert.equal(planIsLarge({ id: "Copilot Max", monthlyCredits: 20000 }), false,
    "credits alone must not mark a plan large");
  assert.equal(planIsLarge({ id: "Ultra", priceUsdMonth: 200 }), true);
  const c = ctx({
    lead: { agent: "copilot", model: "gpt-5-codex", plan: { id: "Copilot Max", monthlyCredits: 20000 } },
    pools: [
      { agent: "copilot", pool: "Codex", window: "weekly", used: 0.1, resetsAt: iso(now + 3 * D) },
      { agent: "copilot", pool: "Chat", window: "weekly", used: 0.1, resetsAt: iso(now + 3 * D) },
    ],
  });
  const r = routeJob({ kind: "routine", files: [] }, c, now);
  assert.equal(r.agent, "devin", `non-large plan should keep the lead brain-only, got ${JSON.stringify(r)}`);
  assert.match(r.why, /not large|weekly/);
  assert.doesNotMatch(r.why, /5\s*h|5-hour|5 hour/i);
}

console.log("constance-planroute.windows.test.mjs: all assertions passed");
