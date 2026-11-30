// constance-handouts.probe.test.mjs — the launch-side wiring for Devin's
// probed model pick: a changed pick is proven before jobLaunchOpts trusts it,
// a failed probe keeps the last working model and logs the reason as a note,
// and an unchanged pick never probes. The probe is a fake module in a child
// process only — no real CLI, HOME credential, keyring or network is touched.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const home = execSync("mktemp -d").toString().trim();
process.env.HOME = home;
delete process.env.XDG_STATE_HOME;
fs.mkdirSync(home, { recursive: true });

const H = await import("./constance-handouts.mjs");
const { store } = await import("./constance-ctx.mjs");

const probeDir = path.join(home, "probes");
fs.mkdirSync(probeDir, { recursive: true });
const probeLog = path.join(home, "probe-calls.log");
const probeModule = (file, ok, reason = "") => {
  fs.writeFileSync(file, `import fs from "node:fs";
export default async ({ model }) => {
  fs.appendFileSync(${JSON.stringify(probeLog)}, model + "\\n");
  return { ok: ${ok ? "true" : "false"}, reason: ${JSON.stringify(reason)}, ms: 1 };
};
`);
  return file;
};
const passProbe = probeModule(path.join(probeDir, "pass.mjs"), true);
const failProbe = probeModule(path.join(probeDir, "fail.mjs"), false, "quota");

// A fixed catalog/live-list pair: the only open free window resolves to
// "swe-2-flash", while the last working model is the older pinned variant.
const CATALOG = { agents: { devin: { freeWindows: [{ model: "SWE-2 Flash", until: "2027-01-01T00:00:00Z" }] } } };
const LIVE = [{ id: "swe-2-flash", name: "SWE-2 Flash" }];
const NOW = "2026-12-01T00:00:00Z";
const base = {
  catalog: CATALOG,
  liveModels: LIVE,
  now: NOW,
  settings: {},
  limitsReadable: false,
};

try {
  // Switch-on-pass: the wanted model answers, so the pick switches to it.
  {
    fs.rmSync(probeLog, { force: true });
    const r = H.devinPickProbedNow({ ...base, lastWorking: "swe-2-flash-medium", probeModule: passProbe, probeEnv: {} });
    assert.equal(r.on, true);
    assert.equal(r.model, "swe-2-flash", "the probed model is kept");
    assert.equal(r.reason, undefined, "a clean switch carries no reason");
    assert.equal(fs.readFileSync(probeLog, "utf8").trim(), "swe-2-flash", "the wanted model was probed once");
  }

  // Stay+reason-on-fail: the wanted model fails, so the working model stays
  // and jobLaunchOpts surfaces the plain reason through the store log.
  {
    fs.rmSync(probeLog, { force: true });
    const failPick = () => H.devinPickProbedNow({ ...base, lastWorking: "swe-2-flash-medium", probeModule: failProbe });
    const r = H.devinPickProbedNow({ ...base, lastWorking: "swe-2-flash-medium", probeModule: failProbe });
    assert.equal(r.on, true);
    assert.equal(r.model, "swe-2-flash-medium", "the working model is kept");
    assert.equal(r.reason, "stayed on swe-2-flash-medium: swe-2-flash failed a test (quota)");
    assert.equal(fs.readFileSync(probeLog, "utf8").trim(), "swe-2-flash");

    const opts = H.jobLaunchOpts({ id: 1474, agent: "devin", worker: "Devin 1" }, failPick);
    assert.deepEqual(opts, { model: "swe-2-flash-medium" }, "the launch keeps the working model");
    const notes = store.readLog().filter((l) => l.kind === "note" && l.text === "stayed on swe-2-flash-medium: swe-2-flash failed a test (quota)");
    assert.equal(notes.length, 1, "the probe failure is logged once as a plain note");
  }

  // No-probe-when-unchanged: the catalog pick is already the working model,
  // so the probe module is never even imported far enough to log a call.
  {
    fs.rmSync(probeLog, { force: true });
    const r = H.devinPickProbedNow({ ...base, lastWorking: "swe-2-flash", probeModule: passProbe });
    assert.equal(r.model, "swe-2-flash");
    assert.equal(r.reason, undefined);
    assert.equal(fs.existsSync(probeLog), false, "an unchanged model is never probed");
  }
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
console.log("constance-handouts.probe: tests passed");
