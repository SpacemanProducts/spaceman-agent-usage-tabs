// The four top tiles: order and ids, the lead's binding window (5h first, else
// highest used with earliest reset on ties), honest "unknown"/"—" for anything
// not reported, the rate tile ("per 1%" on small plans, "accepted/hour" on large
// ones) and isLargePlan's plan-shape rules.
import assert from "node:assert/strict";
import { tiles, isLargePlan } from "./constance-tiles.mjs";
import { fmtTokens } from "./constance-tokens.mjs";

const byId = (list) => Object.fromEntries(list.map((t) => [t.id, t]));

// Every tile is one glanceable line: an id, a label, a value and a one-sentence hint.
const checkTile = (t) => {
  assert.equal(typeof t.id, "string");
  assert.ok(t.id.length > 0);
  assert.equal(typeof t.label, "string");
  assert.ok(t.label.length > 0);
  assert.equal(typeof t.value, "string");
  assert.ok(t.value.length > 0);
  assert.equal(typeof t.hint, "string");
  assert.ok(t.hint.trim().length > 0, `${t.id} hint is empty`);
  assert.equal(t.hint.trim().split(/[.!?]/).filter(Boolean).length, 1, `${t.id} hint is not one sentence`);
};

// Order and ids on a small plan: done, running, session, per 1%.
{
  const t = tiles({ done: 3, running: 2, maxRunning: 6, leadWindows: [], leverageTokensPer1: 1200000 });
  assert.deepEqual(t.map((x) => x.id), ["done", "running", "session", "per 1%"]);
  t.forEach(checkTile);
  assert.equal(byId(t).done.value, "3");
  assert.equal(byId(t).running.value, "2/6");
}

// Running tile: "3/10" with a max, "3" without one, "—" when running isn't reported.
{
  const withMax = byId(tiles({ running: 3, maxRunning: 10 }));
  assert.equal(withMax.running.value, "3/10");
  const noMax = byId(tiles({ running: 3 }));
  assert.equal(noMax.running.value, "3");
  const none = byId(tiles({ maxRunning: 10 }));
  assert.equal(none.running.value, "—");
}

// The 5-hour window binds even when the weekly one is higher.
{
  const t = byId(tiles({
    leadWindows: [
      { kind: "weekly", title: "Weekly", used: 0.9, resetsAt: "2026-12-01T00:00:00Z" },
      { kind: "5h", title: "Session", used: 0.42, resetsAt: "2026-11-28T18:00:00Z" },
    ],
  }));
  assert.equal(t.session.id, "session");
  assert.equal(t.session.value, "42%");
}

// No 5h: the highest used fraction wins.
{
  const t = byId(tiles({
    leadWindows: [
      { kind: "weekly", title: "Weekly", used: 0.5, resetsAt: "2026-12-01T00:00:00Z" },
      { kind: "monthly", title: "Monthly", used: 0.9, resetsAt: "2026-12-15T00:00:00Z" },
    ],
  }));
  assert.equal(t.monthly.value, "90%");
  assert.equal(t.monthly.label, "monthly");
}

// Tie on used: the earliest resetsAt wins; a missing resetsAt sorts last.
{
  const t = byId(tiles({
    leadWindows: [
      { kind: "weekly", title: "Weekly", used: 0.5, resetsAt: "2026-12-10T00:00:00Z" },
      { kind: "monthly", title: "Monthly", used: 0.5 }, // no resetsAt: loses the tie
    ],
  }));
  assert.equal(t.weekly.value, "50%");
  const t2 = byId(tiles({
    leadWindows: [
      { kind: "monthly", title: "Monthly", used: 0.5, resetsAt: "2026-12-10T00:00:00Z" },
      { kind: "weekly", title: "Weekly", used: 0.5, resetsAt: "2026-12-01T00:00:00Z" },
    ],
  }));
  assert.equal(t2.weekly.value, "50%");
}

// The tile label is the window title with a lowercase first letter, and the
// hint names the window kind.
{
  const t = byId(tiles({
    leadWindows: [{ kind: "weekly", title: "Weekly", used: 0.25, resetsAt: "2026-12-01T00:00:00Z" }],
  }));
  assert.equal(t.weekly.id, "weekly");
  assert.equal(t.weekly.label, "weekly");
  assert.equal(t.weekly.value, "25%");
  assert.ok(t.weekly.hint.includes("weekly window"), t.weekly.hint);
}

// Empty or garbage windows: the limit tile says "unknown", never a fake number.
{
  for (const leadWindows of [undefined, null, [], "nope", [{ kind: "weekly" }], [{ kind: "weekly", used: "x" }]]) {
    const t = tiles({ leadWindows });
    assert.equal(t[2].value, "unknown", JSON.stringify(leadWindows));
    assert.equal(t[2].id, "session", "no readable window falls back to the session tile");
  }
}

// used: null is "not reported", not 0 — a lone null-used window stays "unknown".
{
  const t = tiles({ leadWindows: [{ kind: "weekly", title: "Weekly", used: null }] });
  assert.equal(t[2].value, "unknown");
}

// Small plan rate tile: leverage tokens per 1%, "—" when not reported.
{
  const t = byId(tiles({ leverageTokensPer1: 5200000 }));
  assert.equal(t["per 1%"].value, fmtTokens(5200000));
  const none = byId(tiles({ leverageTokensPer1: null }));
  assert.equal(none["per 1%"].value, "—");
  const missing = byId(tiles({}));
  assert.equal(missing["per 1%"].value, "—");
}

// Large plan rate tile: accepted/hour.
{
  const input = { largePlan: true, acceptedJobs: 5, hours: 2 };
  const t = byId(tiles(input));
  assert.equal(t["accepted/hour"].value, "2.5");
  assert.equal(t["per 1%"], undefined, "no per-1% tile on a large plan");
  assert.deepEqual(tiles(input).map((x) => x.id), ["done", "running", "session", "accepted/hour"]);

  for (const hours of [0, undefined]) {
    const bad = byId(tiles({ largePlan: true, acceptedJobs: 5, hours }));
    assert.equal(bad["accepted/hour"].value, "unknown", `hours=${hours}`);
    assert.ok(bad["accepted/hour"].hint.length > 0);
  }
  const noAccepted = byId(tiles({ largePlan: true, hours: 2 }));
  assert.equal(noAccepted["accepted/hour"].value, "unknown");
}

// isLargePlan: $100+/month, or windows with no 5-hour kind.
{
  assert.equal(isLargePlan({ priceUsdMonth: 250 }), true);
  assert.equal(isLargePlan({ priceUsdMonth: 20, windows: ["5h", "weekly"] }), false);
  assert.equal(isLargePlan({ priceUsdMonth: 20, windows: ["weekly", "monthly"] }), true);
  assert.equal(isLargePlan({ windows: [{ kind: "5h" }] }), false);
  assert.equal(isLargePlan(null), false);
  assert.equal(isLargePlan({}), false);
  assert.equal(isLargePlan("pro"), false);
}

// tiles() never throws on garbage input.
{
  for (const bad of [null, undefined, 5, "x", [], true]) {
    const t = tiles(bad);
    assert.equal(t.length, 4);
    t.forEach(checkTile);
  }
}

console.log("constance-tiles: tests passed");
