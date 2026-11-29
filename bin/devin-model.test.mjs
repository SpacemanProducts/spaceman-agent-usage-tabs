// Tests for bin/devin-model.mjs: parseDevinModels on the human `devin models`
// listing, the JSON listing and garbage; pickDevinModel's free-window rules —
// latest open window wins, a window whose model the CLI doesn't list is never
// passed to --model, and after the windows Devin is off unless the owner opted
// into plan quota AND the caller vouches the limits are readable.
// Everything is inline: no real CLI, home folder or network. HOME points at a
// mktemp dir anyway, per the job rules.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";

let fakeHome;
try {
  fakeHome = execSync("mktemp -d -p /var/tmp devin-model-test-XXXXXX 2>/dev/null").toString().trim();
} catch {
  fakeHome = execSync("mktemp -d").toString().trim();
}
process.env.HOME = fakeHome;
fs.mkdirSync(fakeHome, { recursive: true });

const { parseDevinModels, pickDevinModel } = await import("./devin-model.mjs");

// The default `devin models` listing: banner, two family headers with indented
// model rows carrying bracketed notes, and an aliases line that must be skipped.
const LISTING = `Available models

SWE-2 Flash (swe-2-flash)
  swe-2-flash-low      SWE-2 Flash Low      [Free]
  swe-2-flash-medium   SWE-2 Flash Medium   [262K context, Free]

SWE-2.1 (swe-2-1)
  swe-2-1              SWE-2.1              [Free]

aliases: x
`;

// Same listing minus the SWE-2.1 family: the installed CLI only knows the
// swe-2-flash-* ids.
const FLASH_ONLY = `SWE-2 Flash (swe-2-flash)
  swe-2-flash-low      SWE-2 Flash Low      [Free]
  swe-2-flash-medium   SWE-2 Flash Medium   [262K context, Free]
`;

// The catalog shape model-catalog.json uses: agents.devin.freeWindows.
const CATALOG = {
  agents: {
    devin: {
      freeWindows: [
        { model: "SWE-2 Flash", until: "2026-12-04T18:00:00Z" },
        // 2026-12-08T23:59:59-08:00 == 2026-12-09T07:59:59Z: the later window.
        { model: "SWE-2.1", until: "2026-12-08T23:59:59-08:00" },
      ],
    },
  },
};

// --- parseDevinModels -------------------------------------------------------

{
  const models = parseDevinModels(LISTING);
  assert.equal(models.length, 3, "banner, headers and aliases line are not models");
  assert.deepEqual(models.map((m) => m.id), ["swe-2-flash-low", "swe-2-flash-medium", "swe-2-1"]);

  assert.equal(models[0].name, "SWE-2 Flash Low");
  assert.equal(models[0].family, "swe-2-flash");
  assert.equal(models[0].note, "Free");

  assert.equal(models[1].name, "SWE-2 Flash Medium");
  assert.equal(models[1].family, "swe-2-flash");
  assert.equal(models[1].note, "262K context, Free");

  assert.equal(models[2].name, "SWE-2.1");
  assert.equal(models[2].family, "swe-2-1");
  assert.equal(models[2].note, "Free");
}

{
  // `devin models list --format json` shape: families -> variants.
  const doc = {
    families: [
      { slug: "swe-2-1", variants: [{ model_uid: "swe-2-1", label: "SWE-2.1", cost_summary: "Free" }] },
    ],
  };
  assert.deepEqual(parseDevinModels(doc), [
    { id: "swe-2-1", name: "SWE-2.1", family: "swe-2-1", note: "Free" },
  ]);
  // The same doc as raw JSON text parses too.
  assert.deepEqual(parseDevinModels(JSON.stringify(doc)), parseDevinModels(doc));
}

for (const junk of ["", "   \n  ", "not a listing at all", null, undefined, 42, {}]) {
  assert.deepEqual(parseDevinModels(junk), [], `garbage ${JSON.stringify(junk)} yields []`);
}

// --- pickDevinModel ---------------------------------------------------------

{
  // 2026-12-01: both windows open; the one ending latest (SWE-2.1) wins.
  const r = pickDevinModel({ catalog: CATALOG, liveModels: LISTING, now: "2026-12-01T00:00:00Z" });
  assert.equal(r.on, true);
  assert.equal(r.model, "swe-2-1");
  assert.equal(r.free, true);
  assert.match(r.why, /free until/);
}

{
  // Only swe-2-flash-* listed at 2026-12-01: the SWE-2.1 window can't be
  // confirmed, so the SWE-2 Flash window decides. Both rows are Free; the
  // -medium variant wins the tiebreak.
  const r = pickDevinModel({ catalog: CATALOG, liveModels: FLASH_ONLY, now: "2026-12-01T00:00:00Z" });
  assert.equal(r.on, true);
  assert.equal(r.model, "swe-2-flash-medium");
  assert.equal(r.free, true);
}

{
  // 2026-12-05: the SWE-2 Flash window has closed and the still-open SWE-2.1
  // window matches nothing the CLI lists -> off, unconfirmed id.
  const r = pickDevinModel({ catalog: CATALOG, liveModels: FLASH_ONLY, now: "2026-12-05T00:00:00Z" });
  assert.equal(r.on, false);
  assert.equal(r.model, null);
  assert.equal(r.free, false);
  assert.match(r.why, /model id not confirmed by the installed CLI/);
}

{
  // 2026-12-09T09:00Z: both windows ended (the second at 07:59:59Z).
  const r = pickDevinModel({ catalog: CATALOG, liveModels: LISTING, now: "2026-12-09T09:00:00Z" });
  assert.equal(r.on, false);
  assert.equal(r.model, null);
  assert.match(r.why, /free models ended/);
  assert.match(r.why, /may use my Devin plan quota/);
}

{
  // Opt-in alone is not enough: without readable limits Devin stays off.
  const r = pickDevinModel({
    catalog: CATALOG, liveModels: LISTING, now: "2026-12-09T09:00:00Z",
    settings: { constanceDevinPlanQuota: true },
  });
  assert.equal(r.on, false);
  assert.equal(r.model, null);
}

{
  // limitsReadable lives in settings too, but settings can never claim the
  // limits are readable — only the caller's own limitsReadable argument counts.
  const r = pickDevinModel({
    catalog: CATALOG, liveModels: LISTING, now: "2026-12-09T09:00:00Z",
    settings: { constanceDevinPlanQuota: true, limitsReadable: true },
    limitsReadable: false,
  });
  assert.equal(r.on, false);
  assert.equal(r.model, null);
}

{
  // Opt-in AND caller-vouched readable limits: on, but no --model (null) —
  // Devin uses its own default on the owner's plan quota.
  const r = pickDevinModel({
    catalog: CATALOG, liveModels: LISTING, now: "2026-12-09T09:00:00Z",
    settings: { constanceDevinPlanQuota: true },
    limitsReadable: true,
  });
  assert.equal(r.on, true);
  assert.equal(r.model, null);
  assert.equal(r.free, false);
}

{
  // Plan quota allowed but the CLI lists no models at all -> stays off.
  const r = pickDevinModel({
    catalog: CATALOG, liveModels: "", now: "2026-12-09T09:00:00Z",
    settings: { constanceDevinPlanQuota: true },
    limitsReadable: true,
  });
  assert.equal(r.on, false);
  assert.match(r.why, /lists no models/);
}

{
  // A catalog with no Devin free windows at all.
  for (const catalog of [{}, { agents: { devin: { freeWindows: [] } } }, null]) {
    const r = pickDevinModel({ catalog, liveModels: LISTING, now: "2026-12-01T00:00:00Z" });
    assert.equal(r.on, false);
    assert.equal(r.model, null);
    assert.match(r.why, /lists no Devin free windows/);
  }
}

{
  // Malformed inputs never throw.
  assert.doesNotThrow(() => pickDevinModel());
  assert.doesNotThrow(() => pickDevinModel({ catalog: null, liveModels: 42, now: "not-a-date", settings: "nope" }));
  assert.doesNotThrow(() => pickDevinModel({
    catalog: { agents: { devin: { freeWindows: [{ model: "x", until: "garbage" }, { model: "y" }, 7] } } },
    liveModels: LISTING, now: 0, settings: null, limitsReadable: "yes",
  }));
  assert.doesNotThrow(() => pickDevinModel({ catalog: CATALOG, liveModels: ["swe-2-1"], now: -1 }));
}

fs.rmSync(fakeHome, { recursive: true, force: true });
console.log("devin-model: tests passed");
