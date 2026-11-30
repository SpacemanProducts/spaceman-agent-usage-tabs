// Tests for bin/devin-model.mjs's probe wrapper, pickDevinModelProbed: before
// the pick switches Devin to a model different from the one it last used
// successfully, the new model must pass chooseModel's probe. The probe is
// always a fake here — no real CLI, HOME, keyring or network is touched. HOME
// points at a mktemp dir and XDG_STATE_HOME is dropped, per the job rules.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";

let fakeHome;
try {
  fakeHome = execSync("mktemp -d -p /var/tmp devin-model-probe-test-XXXXXX 2>/dev/null").toString().trim();
} catch {
  fakeHome = execSync("mktemp -d").toString().trim();
}
process.env.HOME = fakeHome;
delete process.env.XDG_STATE_HOME;
fs.mkdirSync(fakeHome, { recursive: true });

const { pickDevinModelProbed } = await import("./devin-model.mjs");

// The catalog shape model-catalog.json uses: agents.devin.freeWindows. At
// 2026-12-01 both windows are open and the later one (SWE-2.1) wins, so the
// wanted model is "swe-2-1".
const CATALOG = {
  agents: {
    devin: {
      freeWindows: [
        { model: "SWE-2 Flash", until: "2026-12-04T18:00:00Z" },
        { model: "SWE-2.1", until: "2026-12-08T23:59:59-08:00" },
      ],
    },
  },
};

const LISTING = `Available models

SWE-2 Flash (swe-2-flash)
  swe-2-flash-low      SWE-2 Flash Low      [Free]
  swe-2-flash-medium   SWE-2 Flash Medium   [262K context, Free]

SWE-2.1 (swe-2-1)
  swe-2-1              SWE-2.1              [Free]

aliases: x
`;

const NOW = "2026-12-01T00:00:00Z";
const base = { catalog: CATALOG, liveModels: LISTING, now: NOW };

// --- pass-switches: the new model answers, so Devin switches to it ----------
{
  let calls = 0;
  const probe = async ({ model }) => { calls++; assert.equal(model, "swe-2-1"); return { ok: true, reason: "", ms: 1 }; };
  const r = await pickDevinModelProbed({ ...base, lastWorking: "swe-2-flash-medium", probe });
  assert.equal(r.on, true);
  assert.equal(r.model, "swe-2-1", "switched to the probed model");
  assert.equal(r.free, true);
  assert.equal(calls, 1, "the different model was probed once");
  assert.equal(r.reason, undefined, "no reason string on a clean switch");
}

// --- fail-stays: the new model fails, so the working model is kept ----------
{
  let calls = 0;
  const probe = async ({ model }) => { calls++; assert.equal(model, "swe-2-1"); return { ok: false, reason: "quota", ms: 5 }; };
  const r = await pickDevinModelProbed({ ...base, lastWorking: "swe-2-flash-medium", probe });
  assert.equal(r.on, true);
  assert.equal(r.model, "swe-2-flash-medium", "stayed on the working model");
  assert.equal(calls, 1, "the different model was probed once");
  assert.equal(r.reason, "stayed on swe-2-flash-medium: swe-2-1 failed a test (quota)");
}

// --- same-model-no-probe: wanted === lastWorking, no probe at all -----------
{
  let calls = 0;
  const probe = async () => { calls++; return { ok: true, reason: "", ms: 1 }; };
  const r = await pickDevinModelProbed({ ...base, lastWorking: "swe-2-1", probe });
  assert.equal(r.model, "swe-2-1");
  assert.equal(calls, 0, "the same model is never probed");
  assert.equal(r.reason, undefined);
}

// --- no lastWorking: nothing to compare against, no probe -------------------
{
  let calls = 0;
  const probe = async () => { calls++; return { ok: true, reason: "", ms: 1 }; };
  const r = await pickDevinModelProbed({ ...base, lastWorking: null, probe });
  assert.equal(r.model, "swe-2-1", "the plain verdict is returned unchanged");
  assert.equal(calls, 0, "no probe without a known-good model to switch away from");
}

// --- Devin off (windows ended): the plain verdict, no probe ----------------
{
  let calls = 0;
  const probe = async () => { calls++; return { ok: true, reason: "", ms: 1 }; };
  const r = await pickDevinModelProbed({ catalog: CATALOG, liveModels: LISTING, now: "2026-12-09T09:00:00Z", lastWorking: "swe-2-flash-medium", probe });
  assert.equal(r.on, false);
  assert.equal(r.model, null);
  assert.equal(calls, 0, "an off verdict never probes");
}

// --- a throwing probe is a failed test, not a crash (kept working model) ---
{
  const probe = async () => { throw new Error("cli missing"); };
  const r = await pickDevinModelProbed({ ...base, lastWorking: "swe-2-flash-medium", probe });
  assert.equal(r.model, "swe-2-flash-medium");
  assert.match(r.reason, /stayed on swe-2-flash-medium: swe-2-1 failed a test \(probe error: cli missing\)/);
}

fs.rmSync(fakeHome, { recursive: true, force: true });
console.log("devin-model.probe: tests passed");