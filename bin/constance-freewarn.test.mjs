import assert from "node:assert/strict";
import { freeWarnings } from "./constance-freewarn.mjs";

const catalog = {
  agents: {
    devin: {
      freeWindows: [
        { model: "swe-2-flash", until: "2026-12-04T18:00:00Z" }, // ~5h from now
        { model: "swe-2-pro", until: "2026-12-05T18:00:00Z" },  // ~29h from now (>24h)
        { until: "2026-12-05T12:00:00Z" },                       // no model, ~23h from now
        { model: "old", until: "2026-11-20T12:00:00Z" },        // ended
        { model: "no-until" },                                   // missing until
      ],
    },
    kilo: { freeWindows: [] },
    other: { freeWindows: [{ model: "x", until: "2026-12-04T18:00:00Z" }] },
  },
};

// now = 2026-12-04T13:00:00Z
const now = Date.UTC(2026, 11, 4, 13);

const res = freeWarnings(catalog, now, ["devin", "kilo"]);

// Should return exactly 3 windows: devin's 5h and 23h, other's 5h (all <24h, not ended)
assert.equal(res.length, 3, "only windows within 24h and not ended");

// First: 5h window with model (devin)
const w1 = res.find((r) => r.agent === "devin" && r.model === "swe-2-flash");
assert.ok(w1, "devin 5h window present");
assert.equal(w1.agent, "devin");
assert.equal(w1.model, "swe-2-flash");
assert.equal(w1.hoursLeft, 5);
assert.equal(w1.takeover, "kilo");
assert.equal(w1.text, "Devin free swe-2-flash ends in 5 h (Fri, 04 Dec 2026 18:00:00 UTC); Kilo takes over.");

// Second: 23h window without model (devin)
const w2 = res.find((r) => r.agent === "devin" && r.model === null);
assert.ok(w2, "devin 23h window present");
assert.equal(w2.agent, "devin");
assert.equal(w2.model, null);
assert.equal(w2.hoursLeft, 23);
assert.equal(w2.takeover, "kilo");
assert.equal(w2.text, "Devin free ends in 23 h (Sat, 05 Dec 2026 12:00:00 UTC); Kilo takes over.");

// Third: 5h window with model (other)
const w3 = res.find((r) => r.agent === "other");
assert.ok(w3, "other 5h window present");
assert.equal(w3.agent, "other");
assert.equal(w3.model, "x");
assert.equal(w3.hoursLeft, 5);
assert.equal(w3.takeover, "devin");
assert.equal(w3.text, "Other free x ends in 5 h (Fri, 04 Dec 2026 18:00:00 UTC); Devin takes over.");

// 25h window (>24h) should not appear
assert.ok(!res.find((r) => r.model === "swe-2-pro"), "25h window excluded");

// Ended window should not appear
assert.ok(!res.find((r) => r.model === "old"), "ended window excluded");

// Missing until should not appear
assert.ok(!res.find((r) => r.model === "no-until"), "missing until excluded");

// No takeover when preferOrder has only the same agent
const solo = freeWarnings(catalog, now, ["devin"]);
const soloWin = solo.find((r) => r.model === "swe-2-flash");
assert.ok(soloWin);
assert.equal(soloWin.takeover, null);
assert.equal(soloWin.text, "Devin free swe-2-flash ends in 5 h (Fri, 04 Dec 2026 18:00:00 UTC); no free agent takes over.");

// preferOrder empty -> no takeover
const empty = freeWarnings(catalog, now, []);
const emptyWin = empty.find((r) => r.model === "swe-2-flash");
assert.ok(emptyWin);
assert.equal(emptyWin.takeover, null);
assert.equal(emptyWin.text, "Devin free swe-2-flash ends in 5 h (Fri, 04 Dec 2026 18:00:00 UTC); no free agent takes over.");

// Agent with no freeWindows -> nothing
const none = freeWarnings({ agents: { empty: { freeWindows: [] } } }, now, []);
assert.deepEqual(none, []);

// Invalid catalog shape -> nothing
assert.deepEqual(freeWarnings({}, now, []), []);
assert.deepEqual(freeWarnings({ agents: null }, now, []), []);

// Hours rounding: exactly on boundary
const boundary = Date.UTC(2026, 11, 4, 13);
const catBoundary = { agents: { a: { freeWindows: [{ until: "2026-12-05T13:00:00Z" }] } } };
const rBoundary = freeWarnings(catBoundary, boundary, []);
assert.equal(rBoundary.length, 1);
assert.equal(rBoundary[0].hoursLeft, 24, "exactly 24h counts as within");

console.log("constance-freewarn: tests passed");