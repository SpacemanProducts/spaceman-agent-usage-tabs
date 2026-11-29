// e2e-lead-pick.test.mjs — the smart lead pick end to end through the real
// files: data.json + settings.json under a mktemp XDG_STATE_HOME, then
// leadInfo() (constance-ctx.mjs) and defaultBrain() (constance-leadpick.mjs)
// priced off the real model-catalog.json. An Antigravity Ultra user should get
// antigravity as her brain (once confirmed) while a Claude-only user keeps
// claude, exactly as before the pick existed. No agent CLI, no real home, no
// network; env is set BEFORE the module imports.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Same scratch-root order as constance-statusview.tiles.test.mjs.
let root = "";
for (const base of ["/var/tmp", "/run", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { root = fs.mkdtempSync(path.join(base, "constance-e2e-lead-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-e2e-lead-"));
const home = path.join(root, "home");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");
const TABS = path.join(process.env.XDG_STATE_HOME, "omarchy/agent-usage-tabs");
fs.mkdirSync(TABS, { recursive: true });

const { leadInfo } = await import("./constance-ctx.mjs");
const { defaultBrain } = await import("./constance-leadpick.mjs");
const { loadCatalog } = await import("./model-catalog.mjs");
const CATALOG = loadCatalog();

const writeJSON = (name, data) => fs.writeFileSync(path.join(TABS, name), JSON.stringify(data));
const writeData = (agents) => writeJSON("data.json", { generatedAt: Date.now(), agents });
const writeSettings = (s) => writeJSON("settings.json", s);
const readDataFile = () => JSON.parse(fs.readFileSync(path.join(TABS, "data.json"), "utf8"));

// The detected list brainNow() builds internally (constance-ctx.mjs): one entry
// per lead candidate, plan price resolved through the real catalog so an
// unknown plan id honestly prices as 0.
const LEAD_AGENTS = ["claude", "codex", "grok", "antigravity", "copilot"];
const detectedFrom = (d) => LEAD_AGENTS.map((id) => {
  const a = (d.agents || []).find((x) => x && x.id === id);
  const planId = a?.planDetect?.plan;
  const entry = planId
    ? (CATALOG.agents?.[id]?.plans || []).find((p) => p && (p.id === planId || p.name === planId))
    : null;
  return {
    agent: id,
    signedIn: !!a && a.signedIn !== false && a.installed !== false,
    plan: planId ? { id: planId, priceUsdMonth: Number.isFinite(entry?.priceUsdMonth) ? entry.priceUsdMonth : 0 } : null,
  };
});

// Real catalog plan ids: antigravity google-ai-ultra-20x = $200/mo,
// google-ai-ultra-5x = $100/mo; claude pro (price unknown -> 0), max = $100/mo.
const claudeAgent = (plan = "pro") => ({
  id: "claude", name: "Claude", installed: true, signedIn: true,
  planDetect: { plan, known: true, why: "test" },
});
const agyAgent = (plan, models) => ({
  id: "antigravity", name: "Antigravity", installed: true, signedIn: true,
  planDetect: { plan, known: true, why: "test" },
  models: models || [
    { id: "claude-opus-5-5-thinking", name: "Claude Opus 5.5 (Thinking)" },
    { id: "gemini-4-neon", name: "Gemini 4 Neon" },
  ],
});
// antigravity's brain needs the owner's keyring opt-in or pickBrain falls back
// to claude; constanceBrain itself stays unset in every automatic-pick case.
const AGY_OPTS = { constanceKeyringAgents: ["antigravity"] };

try {
  // (1) Antigravity Ultra ($200) beats Claude pro (unpriced -> 0): the default
  // brain is antigravity and it still asks for the owner's confirmation once.
  writeSettings(AGY_OPTS);
  writeData([agyAgent("google-ai-ultra-20x"), claudeAgent()]);
  {
    const pick = defaultBrain(AGY_OPTS, detectedFrom(readDataFile()));
    assert.equal(pick.brain, "antigravity", "largest detected plan wins");
    assert.equal(pick.needsConfirm, true, "an automatic pick asks once");
    const info = leadInfo(readDataFile());
    assert.equal(info.needsConfirm, true, "leadInfo surfaces the same pending confirm");
    assert.equal(info.model.id, "claude-opus-5-5-thinking", "catalog lead preference is live");
    assert.ok(info.model.why.length > 0, "model.why says where the pick came from");
  }

  // (2) An owner-set constanceBrain is kept verbatim, never overridden — even
  // by a pricier detected plan — and asks for no confirmation.
  writeSettings({ ...AGY_OPTS, constanceBrain: "claude" });
  writeData([agyAgent("google-ai-ultra-20x"), claudeAgent()]);
  {
    const pick = defaultBrain({ ...AGY_OPTS, constanceBrain: "claude" }, detectedFrom(readDataFile()));
    assert.equal(pick.brain, "claude", "owner pick kept");
    assert.equal(pick.needsConfirm, false);
    assert.match(pick.why, /settings\.constanceBrain is "claude"/);
  }

  // (3) constanceBrainConfirmed retires the one-time ask; the automatic pick
  // still lands on antigravity.
  writeSettings({ ...AGY_OPTS, constanceBrainConfirmed: true });
  writeData([agyAgent("google-ai-ultra-20x"), claudeAgent()]);
  {
    const pick = defaultBrain({ ...AGY_OPTS, constanceBrainConfirmed: true }, detectedFrom(readDataFile()));
    assert.equal(pick.brain, "antigravity");
    assert.equal(pick.needsConfirm, false, "confirmed pick never asks again");
  }

  // (4) Claude-only user: with no other signed-in plan detected the brain stays
  // claude — unchanged from before the smart pick (1.58).
  writeSettings(AGY_OPTS);
  writeData([claudeAgent()]);
  {
    const pick = defaultBrain(AGY_OPTS, detectedFrom(readDataFile()));
    assert.equal(pick.brain, "claude", "only claude detected -> claude");
    assert.equal(pick.needsConfirm, true);
  }

  // (5) A price tie picks claude: agy Ultra 5x ($100) vs claude max ($100).
  writeSettings(AGY_OPTS);
  writeData([agyAgent("google-ai-ultra-5x"), claudeAgent("max")]);
  {
    const pick = defaultBrain(AGY_OPTS, detectedFrom(readDataFile()));
    assert.equal(pick.brain, "claude", "tie goes to claude, the safe default");
    assert.match(pick.why, /claude wins the tie at \$100\/mo/);
  }

  // (6) No live model list for the brain: never a guessed model — id stays null
  // and why says why.
  // FAILS: brainTop() drops leadModel's "no live model list for antigravity"
  // reason when it falls back to topModel(), which is also null with no models,
  // so leadInfo(d).model.why comes back "" instead of explaining the null id.
  writeSettings(AGY_OPTS);
  writeData([agyAgent("google-ai-ultra-20x", []), claudeAgent()]);
  {
    const info = leadInfo(readDataFile());
    assert.equal(info.model.id, null, "no live list -> no guessed model id");
    assert.ok(typeof info.model.why === "string" && info.model.why.length > 0,
      `model.why explains the null id (got ${JSON.stringify(info.model.why)})`);
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log("constance-e2e-lead-pick: tests passed");
