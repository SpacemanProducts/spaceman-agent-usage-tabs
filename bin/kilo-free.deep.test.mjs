// Deep edge-case pass for bin/kilo-free.mjs on top of kilo-free.test.mjs.
// The module is pure (no I/O, no clock, no shared state), so the scratch dir
// only exists to satisfy the "never touch the real home folder" rule.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isFreeModel, pickFreeModel, kiloArgs, costCheck, KILO_DEFAULT_MODEL } from "./kilo-free.mjs";
import { launchCommand } from "./constance-agents.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kilo-free-deep-"));
const savedEnv = {};
for (const k of ["HOME", "XDG_STATE_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"]) {
  savedEnv[k] = process.env[k];
  process.env[k] = path.join(tmp, k.toLowerCase());
  fs.mkdirSync(process.env[k], { recursive: true });
}

try {
  // ---- isFreeModel: id pattern edges ----
  assert.equal(isFreeModel(" free "), true, "whitespace around a bare 'free' still matches");
  assert.equal(isFreeModel("   "), false, "whitespace-only id is not free");
  assert.equal(isFreeModel("free"), true, "bare 'free' matches the ^ alternative");
  assert.equal(isFreeModel("provider/FREE"), true, "uppercase /free suffix");
  assert.equal(isFreeModel("provider/model:FREE"), true, "uppercase :free suffix");
  assert.equal(isFreeModel("my-free"), false, "'-free' without / or : is not the free marker");
  assert.equal(isFreeModel("free/x"), false, "leading 'free/' is not a suffix marker");
  assert.equal(isFreeModel("x/free-ish"), false, "'/free-ish' is not '/free'");
  assert.equal(isFreeModel("x:free:extra"), false, ":free must be the suffix");
  assert.equal(isFreeModel("x//free"), true, "double slash still ends in /free");
  assert.equal(isFreeModel("kilo-auto/FREE"), true, "kilo-auto prefix is case-insensitive too");

  // ---- isFreeModel: entry/tag/cost coercion edges ----
  const zero = { cost: { input: 0, output: 0 } };
  assert.equal(isFreeModel("p/m", { ...zero, tag: "  Free  " }), true, "tag is trimmed and lowercased");
  assert.equal(isFreeModel("p/m", { ...zero, tag: "free" }), true, "tag as a plain string (not array)");
  assert.equal(isFreeModel("p/m", { ...zero, labels: ["beta", "FREE"] }), true, "labels array, uppercase");
  assert.equal(isFreeModel("p/m", { ...zero, tags: "free" }), true, "tags as a bare string");
  assert.equal(isFreeModel("p/m", { ...zero, tag: 42 }), false, "non-string tag never counts");
  assert.equal(isFreeModel("p/m", { ...zero, free: 1 }), false, "free must be boolean true, not truthy");
  assert.equal(isFreeModel("p/m", { ...zero, free: "true" }), false, "free string is not boolean true");
  assert.equal(isFreeModel("p/m", { cost: { input: 0 }, tag: "free" }), false, "missing output cost is not zero-cost");
  assert.equal(isFreeModel("p/m", { cost: { input: 0, output: undefined }, tag: "free" }), false, "undefined output is NaN, not zero");
  assert.equal(isFreeModel("p/m", { cost: { input: 0, output: -0 }, tag: "free" }), true, "-0 equals 0");
  assert.equal(isFreeModel("p/m", { cost: "free", tag: "free" }), false, "string cost is not a cost object");
  assert.equal(isFreeModel("p/m", []), false, "array entry has no cost/tag");
  assert.equal(isFreeModel("p/m", "free"), false, "string entry is not an entry object");
  assert.equal(isFreeModel("p/m", { cost: { input: 0, output: 0 }, tag: "free", extra: { deep: true } }), true,
    "extra entry keys are ignored");

  // A models-cache entry reporting real cost vetoes a :free-looking id.
  assert.equal(isFreeModel("x/free", { cost: { input: 1, output: 1 } }), false,
    "a paid cache entry vetoes a free-looking id");
  assert.equal(isFreeModel("x/free", { cost: { input: "0.5", output: 0 } }), false,
    "a numeric-string cost vetoes a free-looking id too");
  assert.equal(isFreeModel("x/free", { cost: { input: 0, output: 0 } }), true,
    "a zero-cost entry does not veto the id");

  // null/false/"" cost fields are unknown, not zero ("unknown is never free").
  assert.equal(isFreeModel("p/m", { cost: { input: null, output: null }, tag: "free" }), false,
    "null cost fields are unknown, not zero");
  assert.equal(isFreeModel("p/m", { cost: { input: false, output: false }, tag: "free" }), false,
    "boolean cost fields are unknown, not zero");
  assert.equal(isFreeModel("p/m", { cost: { input: "", output: "" }, tag: "free" }), false,
    "empty-string cost fields are unknown, not zero");

  // ---- pickFreeModel: non-list and odd item shapes ----
  assert.equal(pickFreeModel("kilo-auto/free"), null, "a bare string is not a list");
  assert.equal(pickFreeModel({ id: "kilo-auto/free" }), null, "a bare object is not a list");
  assert.equal(pickFreeModel(42), null);
  assert.equal(pickFreeModel([null, 7, "", { id: 5 }, { id: "" }, {}, { modelID: null }]), null,
    "every unusable item shape is filtered out");
  assert.equal(pickFreeModel([{ modelID: "m:free" }]), "m:free", "modelID without providerID stays bare");
  assert.equal(pickFreeModel([{ providerID: "p", modelID: "m:free" }]), "p/m:free");
  assert.equal(pickFreeModel([{ modelID: "m" }]), null, "a non-free modelID alone is not picked");
  assert.equal(pickFreeModel([{ id: "winner/free", providerID: "p", modelID: "m" }]), "winner/free",
    "id wins over providerID/modelID when both are present");
  assert.equal(pickFreeModel([{ providerID: "kilo", modelID: "kilo-auto/free" }]), "kilo/kilo-auto/free",
    "providerID+modelID can spell the auto router");
  assert.equal(pickFreeModel(["paid/one", { id: "KILO/KILO-AUTO/FREE" }]), "KILO/KILO-AUTO/FREE",
    "auto match is case-insensitive and the original id is returned");
  // The kilo/-prefixed auto id is preferred over the bare one regardless of order.
  assert.equal(pickFreeModel(["kilo-auto/free", "kilo/kilo-auto/free"]), "kilo/kilo-auto/free",
    "prefixed auto wins even when listed second");
  assert.equal(pickFreeModel([{ id: "prov/m", entry: { cost: { input: 0, output: 0 }, tags: ["free"] } }, "paid/x"]),
    "prov/m", "entry free via tags array inside a list item");
  assert.equal(pickFreeModel([{ id: "prov/m", entry: { cost: { input: 0, output: 0 }, tag: "paid" } }]), null,
    "entry tag that is not 'free' does not count");
  // An item carrying its own cost/tag fields (no entry key) is treated as its
  // own entry here.
  assert.equal(pickFreeModel([{ id: "prov/m", cost: { input: 0, output: 0 }, tag: "free" }]), "prov/m",
    "item.cost makes the item its own cache entry");

  // pickFreeModel accepts the self-entry shape, and kiloArgs reads the same
  // convention, so the same object is free on both sides.
  assert.deepEqual(kiloArgs("hi", { id: "prov/m", cost: { input: 0, output: 0 }, tag: "free" }).slice(4, 6),
    ["-m", "prov/m"], "kiloArgs accepts the self-entry shape pickFreeModel accepts");

  // ---- kiloArgs: model argument shapes ----
  assert.deepEqual(kiloArgs("hi", { providerID: "prov", modelID: "m:free" }).slice(4, 6),
    ["-m", "prov/m:free"], "providerID/modelID object form builds the id");
  assert.deepEqual(kiloArgs("hi", { id: "prov/m", entry: { cost: { input: 0, output: 0 }, tag: "free" } }).slice(4, 6),
    ["-m", "prov/m"], "entry-backed model builds args");
  assert.throws(() => kiloArgs("hi", { id: "prov/m", entry: null }), /not a known free model/,
    "null entry is not free");
  assert.throws(() => kiloArgs("hi", 42), /not a known free model/, "numeric model throws");
  assert.throws(() => kiloArgs("hi", null), /not a known free model/, "null model throws");
  assert.throws(() => kiloArgs("hi", { id: 5, modelID: "m" }), /not a known free model/,
    "non-string id falls through to modelID");
  // Prompt is coerced with String(): non-strings still produce argv.
  assert.equal(kiloArgs(undefined, "kilo-auto/free").at(-1), "undefined", "prompt is String()-coerced");
  assert.equal(kiloArgs(42, "kilo-auto/free").at(-1), "42");

  // ---- pickFreeModel: live-list resolution and fallback ----
  assert.equal(KILO_DEFAULT_MODEL, "kilo/kilo-auto/free", "the documented default is the free auto router");
  // The explicit list wins over the live list when it has a pick.
  assert.equal(pickFreeModel(["kilo-auto/free"], { live: ["kilo/openrouter/free"], fallback: KILO_DEFAULT_MODEL }),
    "kilo-auto/free", "an explicit-list pick beats the live list");
  // With no pick in `list`, the live list is consulted.
  assert.equal(pickFreeModel([], { live: ["kilo/paid/x", "kilo/openrouter/free"] }), "kilo/openrouter/free",
    "live list supplies the pick when the explicit list has none");
  assert.equal(pickFreeModel(null, { live: ["kilo/baidu/x:free", "kilo/kilo-auto/free"] }), "kilo/kilo-auto/free",
    "the prefixed auto router is still preferred inside the live list");
  assert.equal(pickFreeModel(["paid/one", "paid/two"], { live: "not-a-list" }), null,
    "a non-array live option is ignored and the result stays null without fallback");
  // Live {id,name} entries carry no cost/tag data: only explicitly free ids qualify.
  assert.equal(pickFreeModel([], { live: [{ id: "prov/m", name: "M" }, { id: "prov/n:free", name: "N" }] }), "prov/n:free",
    "live entries resolve by id only — a paid-looking id is never picked");
  assert.equal(pickFreeModel([], { live: [{ id: "prov/m", name: "M", cost: { input: 0, output: 0 }, tag: "free" }] }), "prov/m",
    "a live entry that does carry cache fields can still qualify via its entry");
  // The fallback is the last resort: returned only when neither list proves free.
  assert.equal(pickFreeModel([], { live: ["a/paid"], fallback: KILO_DEFAULT_MODEL }), "kilo/kilo-auto/free",
    "fallback applies when the live list has no free model");
  assert.equal(pickFreeModel([], { fallback: KILO_DEFAULT_MODEL }), "kilo/kilo-auto/free",
    "fallback applies with no live list at all");
  assert.equal(pickFreeModel(["a/paid"], { fallback: "  " }), null, "a blank fallback is not a model");
  assert.equal(pickFreeModel(["a/paid"], { fallback: 42 }), null, "a non-string fallback is not a model");
  assert.equal(pickFreeModel("not-a-list", { live: ["x/y:free"] }), "x/y:free",
    "live resolution works even when `list` itself is unusable");

  // ---- LAUNCH.kilo: o.model honored only while provably free ----
  const modelOf = (argv) => argv[argv.indexOf("-m") + 1];
  assert.equal(modelOf(launchCommand("kilo", "do it")), "kilo/kilo-auto/free",
    "no live cache: the launch still defaults to the free auto router");
  assert.equal(modelOf(launchCommand("kilo", "do it", { model: "kilo/openrouter/free" })), "kilo/openrouter/free",
    "a free o.model is honored");
  assert.equal(modelOf(launchCommand("kilo", "do it", { model: "kilo/baidu/x:free" })), "kilo/baidu/x:free",
    "another explicitly free o.model is honored too");
  assert.equal(modelOf(launchCommand("kilo", "do it", { model: "anthropic/claude-opus-4.8" })), "kilo/kilo-auto/free",
    "a non-free o.model is refused and the launch falls back to the default");
  assert.equal(modelOf(launchCommand("kilo", "do it", { model: "" })), "kilo/kilo-auto/free",
    "an empty o.model means no preference");
  // With a cached live list, the default path picks the best free id from it.
  const tabsDir = path.join(process.env.XDG_STATE_HOME, "omarchy", "agent-usage-tabs");
  fs.mkdirSync(tabsDir, { recursive: true });
  fs.writeFileSync(path.join(tabsDir, "live-models.json"), JSON.stringify({
    kilo: { at: Date.now(), models: [
      { id: "kilo/paid/flagship", name: "Flagship" },
      { id: "kilo/openrouter/free", name: "OpenRouter Free" },
      { id: "kilo/baidu/x:free", name: "Baidu Free" },
    ] },
  }));
  assert.equal(modelOf(launchCommand("kilo", "do it")), "kilo/openrouter/free",
    "the launch resolves the live list: first explicitly free id wins");
  assert.equal(modelOf(launchCommand("kilo", "do it", { model: "kilo/baidu/x:free" })), "kilo/baidu/x:free",
    "an explicit free o.model still beats the live pick");
  fs.rmSync(path.join(tabsDir, "live-models.json"));
  assert.equal(modelOf(launchCommand("kilo", "do it")), "kilo/kilo-auto/free",
    "cache removed: back to the default");

  // ---- costCheck: non-string and scalar inputs ----
  for (const junk of [null, undefined, 42, true, {}, [], [1, 2]]) {
    assert.equal(costCheck(junk), null, `costCheck(${JSON.stringify(junk) ?? String(junk)}) is clean`);
  }
  // Well-formed scalar JSON docs parse but carry no records to scan.
  for (const doc of ['"hello"', "42", "true", "null", "[]", "{}", '"{"']) {
    assert.equal(costCheck(doc + "\n"), null, `scalar doc ${doc} is clean`);
  }

  // ---- costCheck: record field type edges ----
  assert.equal(costCheck(JSON.stringify({ modelID: "" })), null, "empty modelID is ignored");
  assert.equal(costCheck(JSON.stringify({ modelID: 5 })), null, "numeric modelID is ignored");
  assert.equal(costCheck(JSON.stringify({ modelID: null, providerID: "p" })), null, "null modelID is ignored");
  assert.equal(costCheck(JSON.stringify({ providerID: "anthropic" })), null, "providerID alone is ignored");
  assert.equal(costCheck(JSON.stringify({ cost: "soon" })), null, "a non-numeric string cost is not a reported cost");
  assert.equal(costCheck(JSON.stringify({ cost: -1 })), null, "negative cost is not a charge");
  assert.equal(costCheck(JSON.stringify({ cost: 1e-9 })).paid, true, "any positive cost flags, however tiny");
  assert.deepEqual(costCheck(JSON.stringify({ cost: 0.5 })), { paid: true, reason: "cost 0.5 reported" },
    "top-level cost field is scanned");
  assert.equal(costCheck(JSON.stringify([{ cost: 0 }, { cost: 0.25 }])).paid, true,
    "a top-level JSON array doc has every element scanned");
  assert.equal(costCheck(JSON.stringify({ items: [{ deep: { cost: 0.5 } }] })).paid, true,
    "cost nested inside arrays is found");

  // A cost reported as a numeric string is checked like the number it spells.
  assert.equal(costCheck(JSON.stringify({ cost: "0.5" })).paid, true,
    "a string-typed cost still flags");
  assert.deepEqual(costCheck(JSON.stringify({ cost: "0.5" })), { paid: true, reason: "cost 0.5 reported" },
    "the reason reports the coerced number");
  assert.equal(costCheck(JSON.stringify({ cost: { input: 0, output: 0.5 } })).paid, true,
    "a cost object with a positive field flags too");
  assert.equal(costCheck(JSON.stringify({ cost: { input: 0, output: 0 } })), null,
    "a cost object of zeros stays clean");

  // records() walks iteratively with no depth cap: a paid signal nested past
  // any fixed limit is still seen.
  let deep = { modelID: "gpt-5" };
  for (let i = 0; i < 10; i++) deep = { wrap: deep };
  assert.equal(costCheck(JSON.stringify(deep)).paid, true,
    "modelID nested past the old depth cap still flags");
  let deepCost = { cost: 0.5 };
  for (let i = 0; i < 12; i++) deepCost = { wrap: deepCost };
  assert.equal(costCheck(JSON.stringify(deepCost)).paid, true,
    "cost nested past the old depth cap still flags");

  // ---- costCheck: stream/buffer edge cases ----
  assert.equal(costCheck('{"a":}\n{"cost":0.5}\n').paid, true,
    "a doc that can never parse is dropped and the next event still scanned");
  assert.equal(costCheck('[\n{"cost":0.5}\n]\n').paid, true,
    "a pretty-printed array still flags (the '[' line is dropped but elements parse)");
  assert.equal(costCheck('{"text":"unterminated\n{"cost":0.5}\n').paid, true,
    "an unterminated-string fragment does not swallow the next event");
  assert.equal(costCheck('{"cost":0.5}\r\n{"cost":0}\r\n').paid, true,
    "CRLF line endings are handled");
  assert.equal(costCheck('   \n\t\n{"cost":0}\n'), null, "whitespace-only lines are skipped");
  // First hit wins: a paid event before a clean one still reports paid.
  assert.deepEqual(costCheck(JSON.stringify({ cost: 0.5 }) + "\n" + JSON.stringify({ cost: 0 })),
    { paid: true, reason: "cost 0.5 reported" });
  // Free-model events with extra unknown fields stay clean.
  assert.equal(costCheck(JSON.stringify({ part: { modelID: "free", providerID: "kilo-auto", weird: { nested: [1, { x: 2 }] }, cost: 0 } })), null,
    "unknown nested fields on a clean event are ignored");
  // modelID/free detection inside deeply nested but in-bounds structures.
  assert.equal(costCheck(JSON.stringify({ a: { b: { c: { d: { e: { f: { g: { modelID: "gpt-5" } } } } } } } })).paid, true,
    "modelID nested eight levels deep is still scanned");

  // ---- costCheck: purity / no shared state ----
  const inputs = [JSON.stringify({ cost: 0.5 }), JSON.stringify({ cost: 0 }), "junk", JSON.stringify({ modelID: "gpt-5" })];
  const results = await Promise.all(inputs.map((s) => Promise.resolve().then(() => costCheck(s))));
  assert.deepEqual(results.map((r) => r && r.paid), [true, null, null, true],
    "concurrent calls are independent (module holds no state)");

  console.log("kilo-free deep: all tests passed");
} finally {
  for (const k of ["HOME", "XDG_STATE_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"]) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}
