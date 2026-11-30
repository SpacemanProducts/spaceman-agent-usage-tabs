// The first-run card and the real-launch gate: everything is injected
// (settings, the collector's data.json record, the model catalog) and nothing
// here touches disk, a CLI or the network, so garbage input must never throw.
import assert from "node:assert/strict";
import { firstRunCard, mayLaunchReal } from "./constance-firstrun.mjs";

// ---------- mayLaunchReal ----------

// Fresh settings: no confirmation and no practice -> a real job may not launch.
{
  const r = mayLaunchReal({});
  assert.equal(r.ok, false);
  assert.equal(r.why, "First run: confirm brain, plan and sandbox on the setup card first.");
}

// The owner confirmed the card once -> real jobs may launch.
{
  const r = mayLaunchReal({ constanceFirstRunDone: true });
  assert.equal(r.ok, true);
  assert.match(r.why, /already confirmed/);
}

// Practice mode is on -> nothing real launches anyway, so the gate opens.
{
  const r = mayLaunchReal({ constancePractice: true });
  assert.equal(r.ok, true);
  assert.match(r.why, /practice mode/);
}

// Done wins over practice being unset; both unset is the refusal above.
{
  const r = mayLaunchReal({ constanceFirstRunDone: true, constancePractice: false });
  assert.equal(r.ok, true);
}

// ---------- firstRunCard on a fresh machine ----------

// Empty settings, no data, no catalog: the card is needed, the sandbox is
// strict, and the brain falls back to claude with "no plan detected".
{
  const r = firstRunCard({ settings: {}, data: {}, catalog: {} });
  assert.equal(r.needed, true);
  assert.equal(r.sandbox.level, "strict");
  assert.equal(r.brain.pick, "claude");
  assert.equal(r.brain.why, "no plan detected");
  assert.equal(r.brain.needsConfirm, true);
  assert.deepEqual(r.plans, []);
  assert.deepEqual(r.missing, ["claude", "codex", "grok", "antigravity", "copilot"]);
}

// Once constanceFirstRunDone is set the card is no longer needed.
{
  const r = firstRunCard({ settings: { constanceFirstRunDone: true }, data: {}, catalog: {} });
  assert.equal(r.needed, false);
}

// ---------- plan rows and the brain pick ----------

const CATALOG = {
  agents: {
    antigravity: { plans: [{ id: "ultra", priceUsdMonth: 250 }] },
    claude: { plans: [{ id: "pro", priceUsdMonth: 20 }] },
  },
};
const DATA = {
  agents: [
    { id: "claude", planDetect: { plan: "pro", known: true } },
    { id: "antigravity", planDetect: { plan: "ultra", known: true } },
    { id: "grok" }, // present but never reported a plan
  ],
};

{
  const r = firstRunCard({ settings: {}, data: DATA, catalog: CATALOG });
  // The bigger priced plan wins the brain pick.
  assert.equal(r.brain.pick, "antigravity");
  assert.match(r.brain.why, /antigravity has the largest detected plan \(\$250\/mo\)/);
  assert.equal(r.brain.needsConfirm, true);

  const byAgent = Object.fromEntries(r.plans.map((p) => [p.agent, p]));
  assert.equal(byAgent.claude.plan, "pro");
  assert.equal(byAgent.claude.known, true);
  assert.equal(byAgent.antigravity.plan, "ultra");
  assert.equal(byAgent.antigravity.known, true);
  // An agent with no planDetect is an honest unknown, never a guess.
  assert.equal(byAgent.grok.plan, null);
  assert.equal(byAgent.grok.known, false);
  assert.match(byAgent.grok.why, /unknown/);

  // Lead agents with no data.json record at all are listed as missing.
  assert.deepEqual(r.missing, ["codex", "copilot"]);
}

// An agent absent from data.agents never reaches the detected list, so its
// plan cannot influence the pick and it shows up in `missing`.
{
  const r = firstRunCard({
    settings: {},
    data: { agents: [{ id: "claude", planDetect: { plan: "pro", known: true } }] },
    catalog: CATALOG,
  });
  assert.equal(r.brain.pick, "claude");
  assert.deepEqual(r.missing, ["codex", "grok", "antigravity", "copilot"]);
}

// data.agents missing or not an array -> same as empty: every lead agent missing.
{
  const r = firstRunCard({ settings: {}, data: { agents: "nope" }, catalog: CATALOG });
  assert.deepEqual(r.missing, ["claude", "codex", "grok", "antigravity", "copilot"]);
  assert.deepEqual(r.plans, []);
}

// ---------- garbage never throws ----------

for (const bad of [null, 42, "x", [], { settings: 5, data: "y" }, { settings: null, data: [1], catalog: "z" }]) {
  const card = firstRunCard(bad);
  assert.equal(typeof card, "object");
  assert.equal(card.needed, true);
  assert.equal(card.sandbox.level, "strict");
  assert.equal(typeof card.brain.pick, "string");
  assert.ok(Array.isArray(card.plans));
  assert.ok(Array.isArray(card.missing));
  const gate = mayLaunchReal(bad);
  assert.equal(gate.ok, false);
}

console.log("constance-firstrun: tests passed");
