// freeWarnNote (constance-board.mjs): the freeWarnings texts joined for the
// Now line — a window ending within 24 h says "ends in N h" and names the
// preferred takeover agent, a far-off window says nothing, and a missing or
// broken catalog is silence, never a throw.
import assert from "node:assert/strict";
import { freeWarnNote } from "./constance-board.mjs";

const now = Date.UTC(2026, 11, 4, 13); // 2026-12-04T13:00:00Z

// A free window ending in ~5 h under "devin" warns and hands off to "kilo".
const catalog = {
  agents: {
    devin: { freeWindows: [{ model: "swe-2-flash", until: "2026-12-04T18:00:00Z" }] },
    kilo: { freeWindows: [] },
  },
};
const near = freeWarnNote(catalog, { now, preferOrder: ["devin", "kilo"] });
assert.match(near, /ends in 5 h/);
assert.match(near, /Kilo takes over/);

// A window 30 h out is beyond the 24 h horizon: nothing to say.
const far = { agents: { devin: { freeWindows: [{ until: "2026-12-05T19:00:00Z" }] } } };
assert.equal(freeWarnNote(far, { now, preferOrder: ["devin", "kilo"] }), "");

// A missing catalog (null, undefined, or the loadCatalog error shape) is "".
assert.equal(freeWarnNote(null, { now }), "");
assert.equal(freeWarnNote(undefined, { now }), "");
assert.equal(freeWarnNote({ agents: {}, error: "cannot read model catalog" }, { now }), "");

console.log("constance-board.freewarn: ok");
