import assert from "node:assert/strict";
import { modelsNote } from "./models-note.mjs";
import { staleNote } from "./model-catalog.mjs";

const DAY = 86400000;
const NOW = Date.parse("2026-11-28T00:00:00Z");
const iso = (ms) => new Date(ms).toISOString();
const freshCatalog = { checkedOn: iso(NOW - 2 * DAY), agents: {} };
const oldCatalog = { checkedOn: iso(NOW - 15 * DAY), agents: {} };
const undatedCatalog = { agents: { grok: { models: [] } } };

// Both fresh -> ""
assert.equal(modelsNote({ catalog: freshCatalog, liveAt: NOW - DAY, now: NOW }), "");

// Undated catalog and no liveAt -> ""
assert.equal(modelsNote({ catalog: undatedCatalog, now: NOW }), "");

// Catalog checkedOn exactly 14 days old -> ""
assert.equal(modelsNote({ catalog: { checkedOn: iso(NOW - 14 * DAY), agents: {} }, now: NOW }), "");

// Catalog 15 days old -> same text staleNote produces
const cat15 = { checkedOn: iso(NOW - 15 * DAY), agents: {} };
assert.equal(modelsNote({ catalog: cat15, now: NOW }), staleNote(cat15, NOW));
assert.ok(staleNote(cat15, NOW).length > 0, "15-day-old catalog should produce a note");

// liveAt 15 days old -> live note only
assert.equal(
  modelsNote({ catalog: freshCatalog, liveAt: NOW - 15 * DAY, now: NOW }),
  "Live model list checked 15 days ago."
);

// Both old -> catalog text + " " + live text
assert.equal(
  modelsNote({ catalog: cat15, liveAt: NOW - 15 * DAY, now: NOW }),
  `${staleNote(cat15, NOW)} Live model list checked 15 days ago.`
);

// Bad liveAt values produce no live note (fresh catalog -> "")
for (const liveAt of [0, null, NaN, "123"]) {
  assert.equal(modelsNote({ catalog: freshCatalog, liveAt, now: NOW }), "", `liveAt=${liveAt}`);
}

// Garbage catalog values never throw and don't invent a note
assert.equal(modelsNote({ catalog: null, liveAt: NOW - DAY, now: NOW }), "");
assert.equal(modelsNote({ catalog: "garbage", liveAt: NOW - DAY, now: NOW }), "");
assert.equal(modelsNote({ catalog: 42, liveAt: NOW - DAY, now: NOW }), "");

// Whole-arg edge cases never throw
assert.doesNotThrow(() => modelsNote(null));
assert.doesNotThrow(() => modelsNote());
assert.equal(typeof modelsNote(null), "string");
assert.equal(typeof modelsNote(), "string");

console.log("models-note: tests passed");
