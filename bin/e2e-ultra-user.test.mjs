// e2e-ultra-user.test.mjs — an Antigravity Ultra user end to end, with a
// mktemp fake home/state, a data.json + quota fixture and NO agent CLI, no
// network, no real home folder:
//
//  (1) Detection: an Antigravity data.json record whose plan is agy.mjs's
//      tierOf "Ultra" plus limits parsed from a quota reply (agy-quota's
//      parseQuota) goes through the real detectPlan(): Google reports
//      "Ultra" for BOTH Ultra plans, so the result is honestly ambiguous —
//      known false, plan null, both google-ai-ultra-5x and
//      google-ai-ultra-20x as candidates — until applyPick() keeps the
//      owner's saved pick. A quota fixture with only weekly buckets yields
//      windows ["weekly"] and never invents a 5-hour window.
//  (2) Default lead: with no constanceBrain in settings.json the
//      defaultBrain() pick for this user is antigravity (the only signed-in
//      plan with a real price once the pick lands) and it still asks for
//      the one-time confirm (constanceBrainConfirmed false -> needsConfirm
//      true). Before the 5x/20x pick the price is unknown, so the tie goes
//      to claude — the safe default. An owner-set constanceBrain is returned
//      verbatim and never overridden by the pricier detected plan.
//  (3) Routing: routeJob() against the real model-catalog.json sends a
//      routine job to the cheaper pool model (Gemini 4 Hydrogen, gemini
//      pool) and a hard job to Claude Sonnet 5.5 (claude-gpt pool) — each
//      only while it is on the fake live list — keeps the extra reserve on
//      the lead's own pool, paces on weekly windows alone (no 5-hour window
//      is assumed), and every answer carries a why string.
//  (4) A Claude Pro user is unchanged: detectPlan() knows "pro", the brain
//      stays claude, and routing still sends worker kinds to the free agent
//      — never back to claude.
//
// env (HOME, XDG_STATE_HOME) is set BEFORE any module that reads it is
// imported; scratch dirs live under /var/tmp and are removed at the end.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Scratch root: /var/tmp first (the job rules), then the usual fallbacks.
let root = "";
for (const base of ["/var/tmp", path.join(os.homedir(), ".cache")]) {
  if (!path.isAbsolute(base)) continue;
  try { root = fs.mkdtempSync(path.join(base, "constance-ultra-")); break; } catch {}
}
if (!root) root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-ultra-"));
assert.ok(path.isAbsolute(root), "scratch root must be absolute");
const home = path.join(root, "home");
const TABS = path.join(root, "state", "omarchy", "agent-usage-tabs");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(TABS, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(root, "state");

// Imports that may read env at load time come only now that HOME and
// XDG_STATE_HOME point at the scratch home.
const { detectPlan, applyPick, needsRecheck } = await import("./plan-detect.mjs");
const { defaultBrain } = await import("./constance-leadpick.mjs");
const { routeJob, planIsLarge } = await import("./constance-planroute.mjs");
const { loadCatalog } = await import("./model-catalog.mjs");
const { parseQuota } = await import("./agy-quota.mjs");

const CATALOG = loadCatalog();
assert.equal(CATALOG.error, undefined, `model catalog loads: ${CATALOG.error}`);

const writeJSON = (name, data) => fs.writeFileSync(path.join(TABS, name), JSON.stringify(data));
const writeData = (agents) => writeJSON("data.json", { generatedAt: Date.now(), agents });
const writeSettings = (s) => writeJSON("settings.json", s);
const readJSON = (name) => JSON.parse(fs.readFileSync(path.join(TABS, name), "utf8"));
const iso = (ms) => new Date(ms).toISOString();
const NOW = Date.now();
const H = 3600e3;

// The detected list defaultBrain() prices off the real catalog: an unknown
// plan id honestly prices as 0 (same rule as e2e-lead-pick's detectedFrom).
const priceOf = (agentId, planId) => {
  const p = (CATALOG.agents?.[agentId]?.plans || []).find((x) => x && (x.id === planId || x.name === planId));
  return p && Number.isFinite(p.priceUsdMonth) ? p.priceUsdMonth : 0;
};
const detectedEntry = (id, planId, signedIn = true) => ({
  agent: id, signedIn,
  plan: planId ? { id: planId, priceUsdMonth: priceOf(id, planId) } : null,
});

// Antigravity quota fixtures in retrieveUserQuotaSummary's shape. Ultra:
// both pools report a 5-hour session bucket and a weekly bucket. Weekly-only:
// the same pools with ONLY weekly buckets — a plan with no 5-hour window.
const quotaFixture = (withSession) => ({
  groups: [
    { displayName: "Claude and GPT models", buckets: [
      ...(withSession ? [{ window: "5h", bucketId: "3p-5h", remainingFraction: 0.7, resetTime: iso(NOW + 5 * H) }] : []),
      { window: "weekly", bucketId: "3p-weekly", remainingFraction: 0.4, resetTime: iso(NOW + 72 * H) },
    ] },
    { displayName: "Gemini models", buckets: [
      ...(withSession ? [{ window: "5h", bucketId: "gemini-5h", remainingFraction: 0.9, resetTime: iso(NOW + 5 * H) }] : []),
      { window: "weekly", bucketId: "gemini-weekly", remainingFraction: 0.5, resetTime: iso(NOW + 72 * H) },
    ] },
  ],
});

// The signals plan-signals.mjs hands detectPlan for antigravity: the data.json
// record's own plan (agy.mjs tierOf) plus its parsed quota bars.
const agySignals = (record) => ({ plan: record.plan, limits: record.limits });

try {
  // ---- (1) detection: "Ultra" is honestly ambiguous until the owner picks.
  const agyRecord = {
    id: "antigravity", name: "Antigravity", installed: true, signedIn: true,
    plan: "Ultra",                                   // agy.mjs tierOf output
    limits: parseQuota(quotaFixture(true)),
    models: [{ id: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" }],
  };
  writeData([agyRecord]);
  const stored = readJSON("data.json").agents.find((a) => a.id === "antigravity");
  assert.equal(stored.plan, "Ultra");
  assert.ok(stored.limits.length >= 4, "the quota fixture produced its bars");

  const detected = detectPlan("antigravity", agySignals(stored), CATALOG);
  assert.equal(detected.agent, "antigravity");
  assert.equal(detected.plan, null, "agy's bare \"Ultra\" names no single plan");
  assert.equal(detected.known, false, "ambiguous detection is not 'known'");
  assert.deepEqual(detected.candidates, ["google-ai-ultra-5x", "google-ai-ultra-20x"],
    "both Ultra plans are candidates, 5x before 20x");
  assert.match(detected.why, /pick yours/, `the why asks the owner to pick: ${detected.why}`);
  assert.ok(detected.windows.includes("5h") && detected.windows.includes("weekly"),
    `quota windows are reported, not invented: ${detected.windows}`);

  // A saved pick that is one of the candidates wins and is marked pickedByYou;
  // running applyPick again keeps it (the pick is never re-litigated).
  const picks = { antigravity: { plan: "google-ai-ultra-20x", at: NOW } };
  const picked = applyPick(detected, picks);
  assert.equal(picked.plan, "google-ai-ultra-20x", "the owner's Ultra pick lands");
  assert.equal(picked.pickedByYou, true);
  assert.equal(picked.name, "Google AI Ultra 20x");
  assert.equal(applyPick(picked, picks).plan, "google-ai-ultra-20x", "a kept pick stays kept");
  // A pick outside the candidates never overrides detection.
  const badPick = applyPick(detected, { antigravity: { plan: "pro", at: NOW } });
  assert.equal(badPick.plan, null, "a non-candidate pick does not stick");
  assert.equal(badPick.pickedByYou, false);

  // A plan whose quota reports only weekly buckets: windows stay honest —
  // ["weekly"], never a made-up "5h".
  const weeklyRecord = { ...agyRecord, limits: parseQuota(quotaFixture(false)) };
  const weeklyDetected = detectPlan("antigravity", agySignals(weeklyRecord), CATALOG);
  assert.deepEqual(weeklyDetected.windows, ["weekly"],
    `no 5-hour window is invented: ${weeklyDetected.windows}`);

  // The collector's daily re-check clock, sanity-checked on the same fixture.
  assert.equal(needsRecheck(NOW - 25 * H, NOW), true, "a day-old check is due");
  assert.equal(needsRecheck(NOW - 1 * H, NOW), false, "a fresh check is not");
  console.log("e2e-ultra-user (1) detection: Ultra ambiguous 5x/20x -> applyPick keeps google-ai-ultra-20x; weekly-only quota invents no 5h — ok");

  // ---- (2) default lead: antigravity once priced, confirm asked once, picks kept.
  const claudeRecord = {
    id: "claude", name: "Claude", installed: true, signedIn: true,
    planDetect: { plan: "pro", known: true, why: "test" },
  };
  writeData([stored, claudeRecord]);
  writeSettings({});

  // Before the 5x/20x pick the Ultra price is unknown (0), tying claude pro —
  // the safe default wins the tie.
  {
    const settings = readJSON("settings.json");
    const unpicked = [detectedEntry("antigravity", null), detectedEntry("claude", "pro")];
    const pick = defaultBrain(settings, unpicked);
    assert.equal(pick.brain, "claude", `unknown Ultra price ties at $0 -> claude (${pick.why})`);
    assert.equal(pick.needsConfirm, true, "any automatic pick asks once");
  }

  // After the pick: antigravity's $200/mo plan is the largest detected, so it
  // is the default lead — and with constanceBrainConfirmed unset it still
  // asks for the one-time confirm.
  {
    const settings = readJSON("settings.json");   // {} — no constanceBrain, no constanceBrainConfirmed
    const detectedList = [detectedEntry("antigravity", picked.plan), detectedEntry("claude", "pro")];
    const pick = defaultBrain(settings, detectedList);
    assert.equal(pick.brain, "antigravity", `largest detected plan leads: ${pick.why}`);
    assert.equal(pick.needsConfirm, true, "constanceBrainConfirmed false -> the one-time confirm is still owed");
    assert.match(pick.why, /\$200\/mo/, `the why prices the plan: ${pick.why}`);
  }

  // A saved constanceBrain is never overridden — even by the pricier plan.
  {
    writeSettings({ constanceBrain: "claude" });
    const settings = readJSON("settings.json");
    const detectedList = [detectedEntry("antigravity", picked.plan), detectedEntry("claude", "pro")];
    const pick = defaultBrain(settings, detectedList);
    assert.equal(pick.brain, "claude", "the owner's saved brain pick stands");
    assert.equal(pick.needsConfirm, false, "a saved pick asks for no confirm");
    assert.match(pick.why, /settings\.constanceBrain is "claude"/);
  }
  console.log("e2e-ultra-user (2) default lead: unpicked Ultra ties to claude; picked Ultra 20x leads as antigravity with one confirm owed; saved pick never overridden — ok");

  // ---- (3) routing: routine -> cheap pool model, hard -> Sonnet, reserve kept.
  const agyNames = (CATALOG.agents.antigravity.models || []).map((m) => m.name);
  const lead = {
    agent: "antigravity",
    model: "Claude Opus 5.5 (thinking)",
    plan: { id: picked.plan, priceUsdMonth: 200, windows: ["weekly"] },
  };
  assert.equal(planIsLarge(lead.plan), true, "Ultra 20x is a large plan");
  const freeAgents = [{ agent: "devin", free: true, slotsFree: 3 }];
  // The fake live list: every catalog name, minus nothing — each pick below is
  // proven live by membership in this list.
  const live = { antigravity: [...agyNames], devin: ["swe-2-flash-medium"] };
  // Pools report ONLY weekly windows — no 5-hour window exists to invent.
  const poolsAt = (claudeGptUsed, geminiUsed = 0.5) => [
    { agent: "antigravity", pool: "claude-gpt", window: "weekly", used: claudeGptUsed, resetsAt: iso(NOW + 72 * H) },
    { agent: "antigravity", pool: "gemini", window: "weekly", used: geminiUsed, resetsAt: iso(NOW + 72 * H) },
  ];
  const ctx = (over = {}) => ({
    lead, pools: poolsAt(0.5), catalog: CATALOG, freeAgents, live, reserve: 0.2, now: NOW, ...over,
  });
  const results = [];
  const route = (task, c) => { const r = routeJob(task, c, NOW); results.push(r); return r; };

  // plan/review never leave the lead's own model.
  for (const kind of ["plan", "review"]) {
    const r = route({ kind, files: [] }, ctx({ pools: poolsAt(0.95, 0.95) }));
    assert.equal(r.agent, "antigravity", kind);
    assert.equal(r.model, lead.model, kind);
  }

  // routine takes the catalog's routine preference on the cheaper gemini pool.
  {
    const r = route({ kind: "routine", files: [] }, ctx());
    assert.equal(r.agent, "antigravity");
    assert.equal(r.model, "Gemini 4 Hydrogen", `routine goes to the cheap pool model: ${r.why}`);
    assert.equal(r.pool, "gemini");
    assert.match(r.why, /routine work goes to Gemini 4 Hydrogen/);
  }

  // hard takes the catalog's hard preference (Claude Sonnet 5.5) while it is
  // live and its pool is under the cap.
  {
    const r = route({ kind: "hard", files: [] }, ctx());
    assert.equal(r.agent, "antigravity");
    assert.equal(r.model, "Claude Sonnet 5.5", `hard goes to Sonnet: ${r.why}`);
    assert.equal(r.pool, "claude-gpt");
    assert.match(r.why, /hard work goes to Claude Sonnet 5\.5/);
  }

  // The lead's own pool keeps an extra reserve: claude-gpt at 70% is still
  // under the usual 80% worker cap, but over the 60% cap her brain pool gets,
  // so workers skip Sonnet and take the next live model with room.
  {
    const r = route({ kind: "hard", files: [] }, ctx({ pools: poolsAt(0.7) }));
    assert.equal(r.agent, "antigravity");
    assert.notEqual(r.model, "Claude Sonnet 5.5", "the lead's pool reserve blocks Sonnet at 70%");
    assert.ok(live.antigravity.includes(r.model), `fallback model is live: ${r.model}`);
    assert.match(r.why, /hard work goes to /);
  }

  // A model missing from the live list is never picked: without Sonnet live,
  // hard falls through to the next usable live model.
  {
    const noSonnet = live.antigravity.filter((n) => n !== "Claude Sonnet 5.5");
    const r = route({ kind: "hard", files: [] }, ctx({ live: { ...live, antigravity: noSonnet } }));
    assert.equal(r.agent, "antigravity");
    assert.notEqual(r.model, "Claude Sonnet 5.5");
    assert.ok(noSonnet.includes(r.model), "the pick must be on the live list");
  }

  // Weekly-only pools pace the plan fine — routing never waits for a 5h window.
  {
    const weeklyOnly = poolsAt(0.4);
    assert.ok(weeklyOnly.every((p) => p.window === "weekly"), "fixture has no 5h window");
    const r = route({ kind: "routine", files: [] }, ctx({ pools: weeklyOnly }));
    assert.equal(r.agent, "antigravity");
    assert.equal(r.model, "Gemini 4 Hydrogen");
  }

  // Every answer carries a non-empty why.
  for (const r of results) assert.ok(typeof r.why === "string" && r.why.trim().length > 0, JSON.stringify(r));
  console.log("e2e-ultra-user (3) routing: routine->Gemini 4 Hydrogen, hard->Claude Sonnet 5.5, lead-pool reserve at 70%, live-list guard, weekly-only pacing — ok");

  // ---- (4) a Claude Pro user is unchanged.
  {
    const claudeDetected = detectPlan("claude",
      { subscriptionType: "pro", limits: [{ title: "Session", percent: 0.1 }, { title: "Weekly", percent: 0.2 }] },
      CATALOG);
    assert.equal(claudeDetected.plan, "pro", `claude pro is known: ${claudeDetected.why}`);
    assert.equal(claudeDetected.known, true);

    writeSettings({});
    const settings = readJSON("settings.json");
    const pick = defaultBrain(settings, [detectedEntry("claude", claudeDetected.plan)]);
    assert.equal(pick.brain, "claude", "only claude detected -> claude, as before");
    assert.equal(pick.needsConfirm, true, "the automatic pick still asks once");

    const claudeLead = { agent: "claude", model: "Opus 5.5", plan: { id: "pro", priceUsdMonth: 0 } };
    assert.equal(planIsLarge(claudeLead.plan), false, "Claude Pro is not a large plan");
    const r = routeJob({ kind: "routine", files: [] },
      { lead: claudeLead, pools: [], catalog: CATALOG, freeAgents, live, reserve: 0.2, now: NOW }, NOW);
    assert.equal(r.agent, "devin", `routine still goes to the free agent: ${r.why}`);
    assert.notEqual(r.agent, "claude", "a small plan never spends claude on workers");
    const rev = routeJob({ kind: "review", files: [] },
      { lead: claudeLead, pools: [], catalog: CATALOG, freeAgents, live, reserve: 0.2, now: NOW }, NOW);
    assert.equal(rev.agent, "claude");
    assert.equal(rev.model, "Opus 5.5", "review stays on the lead's own model");
  }
  console.log("e2e-ultra-user (4) Claude Pro user: plan pro known, brain claude, routine->free agent, review stays claude — ok");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log("e2e-ultra-user: tests passed");
