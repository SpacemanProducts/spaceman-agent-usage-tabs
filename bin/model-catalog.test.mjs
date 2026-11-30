// Tests for bin/model-catalog.mjs: the agy `models` parser, model matching,
// live-list ranking against the catalog, staleness note, and catalog loading.
// Everything runs on an inline catalog and mktemp files — no real home, no CLI.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadCatalog, plansFor, staleNote, matchModel, rankModels, parseAgyModels } from "./model-catalog.mjs";

const catalog = {
  schemaVersion: 1,
  checkedOn: "2026-11-14",
  agents: {
    antigravity: {
      checkedOn: "2026-11-20",
      pools: [
        { id: "cg", name: "Claude and GPT models", match: "^(claude|gpt)" },
        { id: "g", name: "Gemini models" },
      ],
      models: [
        { name: "Claude Opus 5.5 (Thinking)", ids: ["claude-opus-5-5-thinking"], tier: "lead", pool: "cg" },
        { name: "Gemini 4 Neon", ids: ["gemini-4-neon-high", "gemini-4-neon-medium", "gemini-4-neon-low"], tier: "lead", pool: "g" },
        { name: "Claude Sonnet 5.5", ids: ["claude-sonnet-5-5-high", "claude-sonnet-5-5-medium", "claude-sonnet-5-5-low"], tier: "hard", pool: "cg" },
        { name: "Gemini 4 Hydrogen", ids: ["gemini-4-hydrogen-low", "gemini-4-hydrogen-medium", "gemini-4-hydrogen-high", "gemini-4-hydrogen-xhigh"], tier: "routine", pool: "g" },
        { name: "Gemini 3.8 Flash", ids: ["gemini-3.8-flash-low", "gemini-3.8-flash-medium", "gemini-3.8-flash-high"], tier: "routine", pool: "g", removal: "2026-11-30" },
        { name: "Claude Sonnet 4.6", ids: ["claude-sonnet-4-6"], tier: "routine", pool: "cg", removal: "2026-11-30" },
        { name: "GPT-OSS 120B", ids: ["gpt-oss-120b-medium"], tier: "cheap", pool: "cg", removal: "2026-11-30" },
      ],
      preference: { lead: ["Claude Opus 5.5 (thinking)", "Gemini 4 Neon"] },
    },
    devin: {
      models: [{ name: "SWE-2 Flash", ids: ["swe-2-flash-medium"], tier: "lead" }],
      freeWindows: [{ model: "SWE-2 Flash", until: "2026-12-04T18:00:00Z", note: "free window" }],
    },
  },
};
const agy = catalog.agents.antigravity;

// --- parseAgyModels: the real `agy models` format -------------------------

const agyText = [
  "Fetching available models...",
  "gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)",
  "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)",
  "gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)",
  "gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)",
  "gemini-3.8-flash-high\tGemini 3.8 Flash (High)",
  "gemini-3.8-flash-medium\tGemini 3.8 Flash (Medium)",
  "gemini-3.8-flash-low\tGemini 3.8 Flash (Low)",
  "claude-sonnet-4-6\tClaude Sonnet 4.6 (Thinking)",
  "claude-opus-4-6-thinking\tClaude Opus 4.6 (Thinking)",
  "gpt-oss-120b-medium\tGPT-OSS 120B (Medium)",
  "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)", // duplicate id: dropped
  "",
  "this line has no tab",
  "bad id!!\tBad Id",
  "gemini-4-hydrogen-low\t", // empty name: dropped
].join("\n");

const parsed = parseAgyModels(agyText);
assert.equal(parsed.length, 10, "header, blanks, junk and dupes are ignored");
assert.deepEqual(parsed[0], { id: "gemini-4-hydrogen-xhigh", name: "Gemini 4 Hydrogen (XHigh)" });
assert.deepEqual(parsed.map((m) => m.id), [
  "gemini-4-hydrogen-xhigh", "gemini-4-hydrogen-high", "gemini-4-hydrogen-medium", "gemini-4-hydrogen-low",
  "gemini-3.8-flash-high", "gemini-3.8-flash-medium", "gemini-3.8-flash-low",
  "claude-sonnet-4-6", "claude-opus-4-6-thinking", "gpt-oss-120b-medium",
]);
assert.deepEqual(parseAgyModels(""), []);
assert.deepEqual(parseAgyModels(null), []);

// --- matchModel ------------------------------------------------------------

const models = agy.models;
assert.equal(matchModel(models, "gemini-4-hydrogen-high").name, "Gemini 4 Hydrogen");
assert.equal(matchModel(models, { id: "x", name: "Gemini 4 Hydrogen (High)" }).name, "Gemini 4 Hydrogen");
assert.equal(matchModel(models, { name: "GEMINI 4 HYDROGEN (XHIGH)" }).name, "Gemini 4 Hydrogen", "case-insensitive");
assert.equal(matchModel(models, { id: "claude-sonnet-4-6-thinking" }).name, "Claude Sonnet 4.6", "effort suffix on id ignored");
assert.equal(matchModel(models, { name: "Claude Sonnet 4.6 (Thinking)" }).name, "Claude Sonnet 4.6", "effort suffix on name ignored");
assert.equal(matchModel(models, { name: "Gemini 4 Hydrogen" }).name, "Gemini 4 Hydrogen", "no effort still matches");
assert.equal(matchModel(models, { name: "No Such Model" }), null);
assert.equal(matchModel(models, {}), null);
assert.equal(matchModel(null, "x"), null);

// --- rankModels ------------------------------------------------------------

const live = [
  { id: "claude-opus-5-5-thinking", name: "Claude Opus 5.5 (Thinking)" },
  { id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
  { id: "gemini-4-hydrogen-xhigh", name: "Gemini 4 Hydrogen (XHigh)" },
  { id: "gemini-4-hydrogen-low", name: "Gemini 4 Hydrogen (Low)", state: "unavailable" },
  { id: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
  { id: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen (Medium)" },
  { id: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash (High)" },
  { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6 (Thinking)" },
  { id: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
  { id: "gemini-4.1-hydrogen-high", name: "Gemini 4.1 Hydrogen (High)" }, // live, not in catalog
  { id: "orchestrator-carbon", name: "Orchestrator Carbon" },             // live, no catalog family
];

const ranked = rankModels("antigravity", live, catalog, { now: "2026-12-01" });
assert.deepEqual(ranked.map((r) => r.name), [
  "Claude Opus 5.5 (Thinking)",
  "Gemini 4 Neon (High)",
  "Gemini 4.1 Hydrogen (High)",
  "Gemini 4 Hydrogen (XHigh)",
  "Gemini 4 Hydrogen (High)",
  "Gemini 4 Hydrogen (Medium)",
  "Gemini 3.8 Flash (High)",
  "Claude Sonnet 4.6 (Thinking)",
  "GPT-OSS 120B (Medium)",
  "Orchestrator Carbon",
]);
assert.ok(ranked.every((r) => typeof r.why === "string" && r.why.length > 0), "every result explains its rank");

// Preference first, in preference order, then catalog tier order.
assert.match(ranked[0].why, /preference #1 for lead/);
assert.match(ranked[1].why, /preference #2 for lead/);
assert.match(ranked[2].why, /not in the catalog/);
assert.match(ranked[3].why, /tier "routine"/);

// The live list wins: unavailable dropped, catalog models absent live never returned.
assert.ok(!ranked.some((r) => r.name === "Gemini 4 Hydrogen (Low)"), "state unavailable is dropped");
assert.ok(!ranked.some((r) => r.catalogName === "Claude Sonnet 5.5"), "catalog-only model never returned");

// A newer live version of a known family slots directly above the family.
assert.equal(ranked[2].catalogName, null);
assert.match(ranked[2].why, /newer 4\.1 of the Gemini 4 Hydrogen family/);

// Past its removal date but still live: flagged, and the why says why.
const sonnet46 = ranked.find((r) => r.catalogName === "Claude Sonnet 4.6");
assert.equal(sonnet46.removing, true);
assert.match(sonnet46.why, /past its 2026-11-30 removal date but still listed live/);
assert.equal(ranked.find((r) => r.catalogName === "Gemini 3.8 Flash").removing, true);
assert.equal(ranked.find((r) => r.catalogName === "GPT-OSS 120B").removing, true);

// Before the removal dates nothing is flagged.
const early = rankModels("antigravity", live, catalog, { now: "2026-11-28" });
assert.equal(early.find((r) => r.catalogName === "Claude Sonnet 4.6").removing, false);
assert.equal(early.find((r) => r.catalogName === "Gemini 3.8 Flash").removing, false);
assert.equal(early.find((r) => r.catalogName === "GPT-OSS 120B").removing, false);

// An unknown model with no catalog family keeps live order at the very end.
const last = ranked[ranked.length - 1];
assert.equal(last.name, "Orchestrator Carbon");
assert.equal(last.catalogName, null);
assert.equal(last.tier, null);
assert.equal(last.why, "not in the catalog");

// An agent the catalog doesn't know: every entry says so, nothing is invented.
const alien = rankModels("nosuchagent", [{ id: "x-1", name: "X-1" }], catalog, { now: "2026-12-01" });
assert.equal(alien.length, 1);
assert.equal(alien[0].why, 'agent "nosuchagent" is not in the catalog');
assert.equal(plansFor("nosuchagent", catalog).length, 0);
assert.deepEqual(plansFor("antigravity", catalog), []);
assert.deepEqual(plansFor("antigravity", {}), []);

// freeWindows: set before the deadline, gone after.
const devinLive = [{ id: "swe-2-flash-medium", name: "SWE-2 Flash" }];
const before = rankModels("devin", devinLive, catalog, { now: "2026-12-01" });
assert.equal(before[0].freeUntil, "2026-12-04T18:00:00Z");
assert.equal(before[0].freeNote, "free window");
assert.match(before[0].why, /free until 2026-12-04T18:00:00Z/);
const after = rankModels("devin", devinLive, catalog, { now: "2026-12-05" });
assert.equal(after[0].freeUntil, null);
assert.ok(!/free until/.test(after[0].why));

// --- staleNote -------------------------------------------------------------

// checkedOn 2026-11-14: exactly 14 days later is still fresh, one day more warns.
assert.equal(staleNote(catalog, "2026-11-28"), "");
assert.equal(staleNote(catalog, "2026-11-28T00:00:00Z"), "", "exactly 14 days is still fresh");
assert.equal(staleNote(catalog, "2026-11-28T23:59:59Z"), "Model data last checked 2026-11-14, over 14 days ago");
assert.equal(staleNote(catalog, "2026-11-29"), "Model data last checked 2026-11-14, over 14 days ago");
assert.equal(staleNote(catalog, "2026-11-20"), "");
assert.equal(staleNote({}, "2030-01-01"), "");
assert.equal(staleNote(null, "2030-01-01"), "");

// --- loadCatalog -----------------------------------------------------------

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-catalog-test-"));
const missing = path.join(dir, "nope.json");
let c = loadCatalog(missing);
assert.deepEqual(c.agents, {});
assert.match(c.error, /cannot read model catalog/);

const badJson = path.join(dir, "bad.json");
fs.writeFileSync(badJson, "{not json");
c = loadCatalog(badJson);
assert.deepEqual(c.agents, {});
assert.match(c.error, /not valid JSON/);

const arrJson = path.join(dir, "arr.json");
fs.writeFileSync(arrJson, "[1,2,3]");
c = loadCatalog(arrJson);
assert.deepEqual(c.agents, {});
assert.match(c.error, /not a JSON object/);

const goodJson = path.join(dir, "good.json");
fs.writeFileSync(goodJson, JSON.stringify(catalog));
c = loadCatalog(goodJson);
assert.equal(c.agents.antigravity.models.length, 7);
assert.equal(c.error, undefined);

// The default path (../model-catalog.json next to the module) once the file exists.
const defaultPath = fileURLToPath(new URL("../model-catalog.json", import.meta.url));
if (fs.existsSync(defaultPath)) {
  const d = loadCatalog();
  assert.equal(typeof d.agents, "object");
} else {
  console.log("model-catalog: model-catalog.json not present at repo root — default-path load check skipped");
}

console.log("model-catalog: tests passed");
