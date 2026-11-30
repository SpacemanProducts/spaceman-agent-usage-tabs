// jobLaunchOpts for Devin: the model comes from devinPickNow's verdict
// (injected here), never hardcoded past the free window.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "devinmodel-"));
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(home, ".local/state");
const { jobLaunchOpts } = await import("./constance-handouts.mjs");
const { launchCommand } = await import("./constance-agents.mjs");

const job = { agent: "devin" };
// No live list: keep today's pin.
assert.deepEqual(jobLaunchOpts(job, () => undefined), {});
assert.ok(launchCommand("devin", "p", {}).includes("swe-2-flash-medium"));
// Open free window: that confirmed model.
const o = jobLaunchOpts(job, () => ({ on: true, model: "swe-2.1", why: "free until" }));
assert.deepEqual(o, { model: "swe-2.1" });
const argv = launchCommand("devin", "p", o);
assert.equal(argv[argv.indexOf("--model") + 1], "swe-2.1");
// Plan quota allowed: Devin's own default, no --model at all.
const q = jobLaunchOpts(job, () => ({ on: true, model: null, why: "free windows ended" }));
assert.deepEqual(q, { model: null });
assert.ok(!launchCommand("devin", "p", q).includes("--model"));
// Ended windows, no opt-in: refused with the reason.
assert.throws(() => jobLaunchOpts(job, () => ({ on: false, model: null, why: "free window ended 2026-12-04" })), /no free model right now \(free window ended 2026-12-04\)/);
assert.throws(() => jobLaunchOpts(job, () => null), /unknown/);
// Other agents untouched.
assert.deepEqual(jobLaunchOpts({ agent: "grok" }, () => { throw new Error("not called"); }), {});
// Default path with a fake home and no live-models.json keeps the pin.
assert.deepEqual(jobLaunchOpts(job), {});
fs.rmSync(home, { recursive: true, force: true });
console.log("constance-handouts.devinmodel: tests passed");
