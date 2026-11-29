import assert from "node:assert/strict";
import { routeJob, planIsLarge } from "./constance-planroute.mjs";

// An inline model catalog: the lead agent is Antigravity on Claude Opus 5.5
// (pool "Claude/GPT", the pool her own brain calls draw from), with a cheaper
// Sonnet for hard work and Gemini 4 Hydrogen for routine work. Devin is the
// free agent with its own routine preference.
const catalog = {
  agents: {
    antigravity: {
      models: [
        { name: "Claude Opus 5.5", pool: "Claude/GPT", tier: 3 },
        { name: "Claude Sonnet 5.5", pool: "Claude/GPT", tier: 2 },
        { name: "Gemini 4 Hydrogen", pool: "Gemini", tier: 1 },
      ],
      preference: { lead: "Claude Opus 5.5", hard: "Claude Sonnet 5.5", routine: "Gemini 4 Hydrogen" },
    },
    devin: {
      models: [{ name: "swe-2-flash-medium", pool: "free", tier: 1 }],
      preference: { routine: "swe-2-flash-medium" },
    },
  },
};

const now = Date.UTC(2026, 10, 28, 12);
const H = 3600e3;
const iso = (ms) => new Date(ms).toISOString();

const lead = (plan) => ({ agent: "antigravity", model: "Claude Opus 5.5", plan });
const ultra = { id: "Ultra", priceUsdMonth: 200 };
const live = {
  antigravity: ["Claude Opus 5.5", "Claude Sonnet 5.5", "Gemini 4 Hydrogen"],
  devin: ["swe-2-flash-medium"],
};
const freeDevin = [{ agent: "devin", free: true, slotsFree: 3 }];

// One reading per pool window; resetsAt far away unless a test says otherwise.
const pools = (claudeUsed = 0.1, geminiUsed = 0.1, extra = {}) => [
  { agent: "antigravity", pool: "Claude/GPT", window: "5h", used: claudeUsed, resetsAt: iso(now + 4 * H), ...extra.claude },
  { agent: "antigravity", pool: "Gemini", window: "5h", used: geminiUsed, resetsAt: iso(now + 4 * H), ...extra.gemini },
];
const ctx = (over = {}) => ({
  lead: lead(ultra),
  pools: pools(),
  catalog,
  freeAgents: freeDevin,
  live,
  reserve: 0.2,
  now,
  ...over,
});

// Ultra plan, both pools fresh: routine takes the cheapest routine model, hard
// takes the designated hard model — both stay on the lead agent.
{
  const r = routeJob({ kind: "routine", files: [] }, ctx(), now);
  assert.equal(r.agent, "antigravity");
  assert.equal(r.model, "Gemini 4 Hydrogen");
  assert.equal(r.pool, "Gemini");
  const h = routeJob({ kind: "hard", files: [] }, ctx(), now);
  assert.equal(h.agent, "antigravity");
  assert.equal(h.model, "Claude Sonnet 5.5");
  assert.equal(h.pool, "Claude/GPT");
}

// plan and review are judgment calls: they never leave the lead's own model,
// even with every pool at 95%.
{
  const full = ctx({ pools: pools(0.95, 0.95) });
  for (const kind of ["plan", "review"]) {
    const r = routeJob({ kind, files: [] }, full, now);
    assert.equal(r.agent, "antigravity", kind);
    assert.equal(r.model, "Claude Opus 5.5", kind);
    assert.match(r.why, new RegExp(`${kind} stays with the lead's own model`));
  }
}

// The lead's own pool keeps a double reserve for her brain calls: at 65% used
// with reserve 0.2 the Claude/GPT pool (cap 60%) is closed to workers while the
// Gemini pool (cap 80%) still takes hard work.
{
  const r = routeJob({ kind: "hard", files: [] }, ctx({ pools: pools(0.65, 0.1) }), now);
  assert.equal(r.agent, "antigravity");
  assert.equal(r.pool, "Gemini", "hard work leaves the lead's own pool");
  assert.equal(r.model, "Gemini 4 Hydrogen");
}

// A plan whose only windows are monthly is paced on exactly those — no 5-hour
// window is assumed — and the why names the window that was read.
{
  const monthly = [
    { agent: "antigravity", pool: "Claude/GPT", window: "monthly", used: 0.3, resetsAt: iso(now + 20 * 24 * H) },
    { agent: "antigravity", pool: "Gemini", window: "monthly", used: 0.4, resetsAt: iso(now + 20 * 24 * H) },
  ];
  const r = routeJob({ kind: "routine", files: [] }, ctx({ pools: monthly }), now);
  assert.equal(r.agent, "antigravity");
  assert.equal(r.model, "Gemini 4 Hydrogen");
  assert.match(r.why, /monthly/);
}

// A small plan keeps the lead agent brain-only; workers come from free agents,
// which pick their catalog routine preference when the live list carries it.
{
  const small = ctx({ lead: lead({ id: "Pro", priceUsdMonth: 20 }) });
  assert.equal(planIsLarge(small.lead.plan), false);
  const r = routeJob({ kind: "routine", files: [] }, small, now);
  assert.equal(r.agent, "devin");
  assert.equal(r.model, "swe-2-flash-medium");
  assert.equal(r.pool, "free");
  assert.match(r.why, /not large/);
}

// A model missing from the agent's live list is never chosen: routine falls
// through to the next live candidate instead of guessing Gemini is up.
{
  const noGemini = ctx({ live: { ...live, antigravity: ["Claude Opus 5.5", "Claude Sonnet 5.5"] } });
  const r = routeJob({ kind: "routine", files: [] }, noGemini, now);
  assert.equal(r.agent, "antigravity");
  assert.equal(r.model, "Claude Sonnet 5.5");
  assert.notEqual(r.model, "Gemini 4 Hydrogen");
}

// No live list at all means no model can be proven live: the work goes to a
// free agent when one has a slot, else the answer is null with the reason.
{
  const noLive = ctx({ live: {} });
  const toFree = routeJob({ kind: "routine", files: [] }, noLive, now);
  assert.equal(toFree.agent, "devin");
  const stranded = routeJob({ kind: "routine", files: [] }, ctx({ live: {}, freeAgents: [] }), now);
  assert.equal(stranded.agent, null);
  assert.match(stranded.why, /no live model list/);
}

// Both pools full and no free slot: null, and the why names the fullest pool
// and the reserve line — never a guessed "live list" problem.
{
  const r = routeJob({ kind: "hard", files: [] }, ctx({ pools: pools(0.95, 0.9), freeAgents: [] }), now);
  assert.equal(r.agent, null);
  assert.match(r.why, /Claude\/GPT pool 95% of 5h used/, "the fullest pool is named");
  assert.match(r.why, /reserve line/);
  assert.doesNotMatch(r.why, /live list/);
}

// Lead room resetting within 2h would go to waste, so an expiring pool wins the
// pick: with Claude/GPT resetting soon, routine takes Sonnet there instead of
// the usual Gemini preference, and the why says why.
{
  const expiring = ctx({
    pools: [
      { agent: "antigravity", pool: "Claude/GPT", window: "5h", used: 0.5, resetsAt: iso(now + H) },
      { agent: "antigravity", pool: "Gemini", window: "5h", used: 0.5, resetsAt: iso(now + 4 * H) },
    ],
  });
  const r = routeJob({ kind: "routine", files: [] }, expiring, now);
  assert.equal(r.agent, "antigravity");
  assert.equal(r.model, "Claude Sonnet 5.5", "the expiring pool's model is preferred");
  assert.equal(r.pool, "Claude/GPT");
  assert.match(r.why, /resets within 2h/);
  // Control: same readings with the reset far away -> the routine preference wins.
  const calm = routeJob({ kind: "routine", files: [] }, ctx(), now);
  assert.equal(calm.model, "Gemini 4 Hydrogen");
}

// Malformed input never throws: missing task, null ctx, wrong types — every
// call still returns a plain answer object.
{
  assert.doesNotThrow(() => routeJob(undefined, undefined, undefined));
  assert.doesNotThrow(() => routeJob(null, null, "not-a-number"));
  assert.doesNotThrow(() => routeJob("junk", 42, {}));
  assert.doesNotThrow(() => routeJob({ kind: "bogus" }, { lead: "x", pools: "y", live: 7 }, now));
  const r = routeJob(null, null);
  assert.equal(typeof r, "object");
  assert.equal(r.agent, null);
  assert.equal(typeof r.why, "string");
}

console.log("constance-planroute: tests passed");
