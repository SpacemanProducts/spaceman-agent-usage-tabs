import assert from "node:assert/strict";
import { defaultBrain, leadModel } from "./constance-leadpick.mjs";

// Inline catalog shaped like model-catalog.json (agents.<id>.preference.lead, pools,
// models with pool fields).
const CATALOG = {
  agents: {
    antigravity: {
      pools: [
        { id: "cg", name: "Claude and GPT models", match: "^(claude|gpt)" },
        { id: "gem", name: "Gemini models", match: "^gemini" },
      ],
      preference: { lead: ["Claude Opus 5.5 (thinking)", "Gemini 4 Neon", "Orchestrator"] },
      models: [
        { name: "Claude Opus 5.5", ids: ["claude-opus-5-5-thinking"], pool: "cg" },
        { name: "Gemini 4 Neon", ids: ["gemini-4-neon"], pool: "gem" },
        { name: "Orchestrator", ids: ["orchestrator"], pool: "gem" },
      ],
    },
    claude: { pools: [], models: [], preference: { lead: ["Opus 5.5"] } },
    copilot: { pools: [], models: [], preference: { lead: ["Opus 5.5"] } },
    codex: { pools: [], models: [], preference: { lead: ["GPT-6.2 Astra"] } },
    grok: { pools: [], models: [], preference: { lead: ["Grok 4.7"] } },
  },
};
const CTX = { catalog: CATALOG };

const det = (agent, priceUsdMonth, signedIn = true) => ({
  agent,
  plan: priceUsdMonth == null ? null : { id: `${agent}-plan`, priceUsdMonth },
  signedIn,
});

// ---------- defaultBrain ----------

// An owner-set constanceBrain is returned unchanged and never overridden.
{
  const r = defaultBrain({ constanceBrain: "grok" }, [det("claude", 200), det("codex", 500)]);
  assert.equal(r.brain, "grok");
  assert.equal(r.needsConfirm, false);
  assert.match(r.why, /settings\.constanceBrain is "grok"/);
}

// Largest priceUsdMonth wins among signed-in candidates.
{
  const r = defaultBrain({}, [det("claude", 20), det("codex", 200), det("grok", 100)]);
  assert.equal(r.brain, "codex");
  assert.match(r.why, /codex has the largest detected plan \(\$200\/mo\)/);
  assert.equal(r.needsConfirm, true, "an automatic pick asks for confirmation once");
}

// A tie goes to claude (LEAD_CANDIDATES order), whatever order `detected` arrives in.
{
  const r = defaultBrain({}, [det("codex", 200), det("claude", 200)]);
  assert.equal(r.brain, "claude");
  assert.match(r.why, /claude wins the tie at \$200\/mo/);
}

// Unknown plan counts as 0: a sole signed-in agent with no plan still gets picked,
// priced as "no paid plan", and loses to any priced plan.
{
  const r = defaultBrain({}, [det("grok", null)]);
  assert.equal(r.brain, "grok");
  assert.match(r.why, /no paid plan/);
  const r2 = defaultBrain({}, [det("grok", null), det("claude", 20)]);
  assert.equal(r2.brain, "claude", "unknown plan (0) loses to a priced plan");
}

// A signed-out agent is excluded even with the biggest plan.
{
  const r = defaultBrain({}, [det("codex", 999, false), det("grok", 5)]);
  assert.equal(r.brain, "grok");
}

// constanceBrainConfirmed: true means an automatic pick no longer asks.
{
  const r = defaultBrain({ constanceBrainConfirmed: true }, [det("claude", 20)]);
  assert.equal(r.brain, "claude");
  assert.equal(r.needsConfirm, false);
}

// Nothing detected (or nothing signed in) -> claude, "no plan detected".
{
  const r = defaultBrain({}, []);
  assert.equal(r.brain, "claude");
  assert.equal(r.why, "no plan detected");
  assert.equal(r.needsConfirm, true);
  const r2 = defaultBrain({}, [det("claude", 50, false)]);
  assert.equal(r2.brain, "claude");
  assert.equal(r2.why, "no plan detected");
}

// ---------- leadModel ----------

const AGY_LIVE = [
  { id: "claude-opus-5-5-thinking", name: "Claude Opus 5.5 (Thinking)" },
  { id: "gemini-4-neon", name: "Gemini 4 Neon" },
  { id: "orchestrator", name: "Orchestrator" },
];

// Live ids resolve to the first catalog lead preference; every live entry is an option.
{
  const r = leadModel("antigravity", AGY_LIVE, {}, CTX);
  assert.equal(r.id, "claude-opus-5-5-thinking");
  assert.match(r.why, /catalog lead preference "Claude Opus 5\.5 \(thinking\)"/);
  assert.deepEqual(r.options.map((o) => o.id), ["claude-opus-5-5-thinking", "gemini-4-neon", "orchestrator"],
    "Orchestrator stays in the options for the picker");
}

// A >=80% window on the model's quota pool skips that preference for the next one.
{
  const ctx = { catalog: CATALOG, pools: [{ title: "Claude/GPT Weekly", percent: 85 }] };
  const r = leadModel("antigravity", AGY_LIVE, {}, ctx);
  assert.equal(r.id, "gemini-4-neon");
  assert.match(r.why, /skipped/);
  assert.match(r.why, /Claude Opus 5\.5 \(thinking\) skipped: its quota pool is >=80% used/);
}

// Below 80% the first preference stands.
{
  const ctx = { catalog: CATALOG, pools: [{ title: "Claude/GPT Weekly", percent: 79 }] };
  const r = leadModel("antigravity", AGY_LIVE, {}, ctx);
  assert.equal(r.id, "claude-opus-5-5-thinking");
  assert.doesNotMatch(r.why, /skipped/);
}

// A live constanceBrainModel wins over the catalog preferences.
{
  const r = leadModel("antigravity", AGY_LIVE, { constanceBrainModel: "gemini-4-neon" }, CTX);
  assert.equal(r.id, "gemini-4-neon");
  assert.match(r.why, /settings\.constanceBrainModel "gemini-4-neon"/);
}

// A gone override is said so and the pick falls back to the catalog lead.
{
  const r = leadModel("antigravity", AGY_LIVE, { constanceBrainModel: "gpt-9-ultra" }, CTX);
  assert.match(r.why, /settings\.constanceBrainModel "gpt-9-ultra" is not on the live list/);
  assert.equal(r.id, "claude-opus-5-5-thinking");
}

// No catalog default is live -> first live model, saying so.
{
  const live = [{ id: "haiku-5-5", name: "Haiku 5.5" }, { id: "sonnet-5-5", name: "Sonnet 5.5" }];
  const r = leadModel("claude", live, {}, CTX);
  assert.equal(r.id, "haiku-5-5");
  assert.match(r.why, /no catalog lead default is live/);
  assert.match(r.why, /first live model/);
}

// No live list at all -> id null, honest why.
{
  const r = leadModel("grok", [], {}, CTX);
  assert.equal(r.id, null);
  assert.equal(r.name, null);
  assert.equal(r.why, "no live model list for grok");
  assert.deepEqual(r.options, []);
}

// An effort suffix on the live id still matches the catalog name.
{
  const r = leadModel("antigravity", [{ id: "gemini-4-neon-high", name: "Gemini 4 Neon High" }], {}, CTX);
  assert.equal(r.id, "gemini-4-neon-high");
  assert.match(r.why, /catalog lead preference "Gemini 4 Neon"/);
  // String entries (id only) work the same way.
  const r2 = leadModel("antigravity", ["gemini-4-neon-high"], {}, CTX);
  assert.equal(r2.id, "gemini-4-neon-high");
}

// Entries marked state "unavailable" are left out of the options entirely.
{
  const live = [
    { id: "old-model", name: "Old Model", state: "unavailable" },
    { id: "grok-4-7", name: "Grok 4.7" },
  ];
  const r = leadModel("grok", live, {}, CTX);
  assert.deepEqual(r.options.map((o) => o.id), ["grok-4-7"]);
  assert.equal(r.id, "grok-4-7");
  assert.match(r.why, /catalog lead preference "Grok 4\.7"/);
}

console.log("constance-leadpick: tests passed");
