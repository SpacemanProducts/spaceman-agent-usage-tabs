// bin/constance-doctor.mjs + constance-doctor-probes.mjs: every failing,
// warning (grey) or skipped line of `constance doctor` carries one plain
// reason and one plain next step — from constance-reasons.mjs's table where a
// key fits (reasonFor), plain inline text otherwise. Driven through the real
// doctor() over realProbes() with seeded data.json records and stubbed
// which/run: no real CLI, no network, no real home, never the real keyring.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeScratchDir } from "./scratch-root.mjs";

// Same fallback chain as bin/constance-handouts.firstrun.test.mjs: /var/tmp
// first, then ~/.cache, then an ignored .cthome.* folder in the checkout —
// the one writable place inside Constance's own worker sandboxes.
const cacheBase = path.join(os.homedir(), ".cache");
const checkout = path.dirname(new URL(".", import.meta.url).pathname);
const bases = [
  { dir: "/var/tmp", prefix: "constance-doctor-reasons-" },
  { dir: cacheBase, prefix: "constance-doctor-reasons-" },
  { dir: checkout, prefix: ".cthome.doctor-reasons-" },
];
const home = makeScratchDir("constance-doctor-reasons-", { bases, skipTmp: true, tmpFallback: "always" });
assert.ok(home, "no scratch folder outside the Omarchy plugins folder");
process.on("exit", () => { try { fs.rmSync(home, { recursive: true, force: true }); } catch {} });
process.env.HOME = home;

const { doctor, formatReport } = await import("./constance-doctor.mjs");
const { realProbes, networkFailure } = await import("./constance-doctor-probes.mjs");
const { reasonFor } = await import("./constance-reasons.mjs");

const check = (row, name) => row.checks.find((c) => c.name === name);

// --- networkFailure(): real network markers yes, ordinary "network" text no ---
{
  for (const yes of ["getaddrinfo EAI_AGAIN api.example.com", "connect ENOTFOUND host",
    "connect ECONNREFUSED 127.0.0.1:443", "request timed out", "Limits unavailable (network).",
    "socket timeout", "network is down", "fetch failed"]) {
    assert.equal(networkFailure(yes), true, `network marker: ${yes}`);
  }
  for (const no of ["provider network policy blocks reads", "the network is fine",
    "network-pro model listed", "", null, undefined, "sign-in expired"]) {
    assert.equal(networkFailure(no), false, `ordinary text must not be network: ${no}`);
  }
}

// --- seeded records -> real probes -> doctor(): one plain reason + next each ---
const data = { agents: [
  // sign-in expired
  { id: "claude", signedIn: false, status: "Claude sign-in expired: open Claude Code once" },
  // keyring locked
  { id: "grok", signedIn: false, status: "keyring locked — no saved secret for grok" },
  // a limit at N%
  { id: "codex", signedIn: true, cantRead: "hit its weekly limit — 97% used" },
  // network down
  { id: "antigravity", signedIn: true, cantRead: "Limits unavailable (network)." },
  // setting off: copilot's keyring login isn't opted into the sandbox
  { id: "copilot", signedIn: true, limits: [{}], models: ["m"] },
  // negative: ordinary text containing "network" is NOT a network failure
  { id: "kilo", signedIn: true, cantRead: "provider network policy blocks reads" },
  // devin: no record at all -> grey lines
] };
const probes = realProbes({
  home, data, settings: {},
  which: () => "/usr/bin/fake-agent",
  run: () => ({ status: 0, stdout: "fake-agent 1.0\n" }),
});
const rows = doctor(probes);
assert.equal(rows.length, 7, "one row per agent");

// Every failing/warning/skipped line carries a non-empty plain reason and
// next step — pass lines are exempt.
for (const row of rows) {
  for (const c of row.checks) {
    if (c.ok === true) continue;
    assert.equal(typeof c.reason, "string", `${row.agent}/${c.name}: reason is a string`);
    assert.ok(c.reason.trim() !== "", `${row.agent}/${c.name}: non-empty reason (got ${JSON.stringify(c.reason)})`);
    assert.equal(typeof c.next, "string", `${row.agent}/${c.name}: next is a string`);
    assert.ok(c.next.trim() !== "", `${row.agent}/${c.name}: non-empty next step (got ${JSON.stringify(c.next)})`);
  }
}

// sign-in expired -> the signin-expired reason and its next step.
{
  const c = check(rows.find((r) => r.agent === "claude"), "signed in");
  assert.equal(c.ok, false);
  const rr = reasonFor("signin-expired", { agent: "Claude Code" });
  assert.equal(c.reason, rr.reason);
  assert.equal(c.next, rr.next);
  assert.match(c.next, /sign in/i);
}

// keyring locked -> the keyring-locked reason (unlock the desktop keyring).
{
  const c = check(rows.find((r) => r.agent === "grok"), "signed in");
  assert.equal(c.ok, false);
  const rr = reasonFor("keyring-locked", { agent: "Grok" });
  assert.equal(c.reason, rr.reason);
  assert.equal(c.next, rr.next);
  assert.match(c.next, /keyring/i);
}

// limit at N% -> limit-hit with the reported percent filled in.
{
  const c = check(rows.find((r) => r.agent === "codex"), "limits readable");
  assert.equal(c.ok, false);
  const rr = reasonFor("limit-hit", { agent: "Codex", pct: 97 });
  assert.equal(c.reason, rr.reason, "reason names the hit limit at 97%");
  assert.ok(c.reason.includes("97%"), `percent filled in: ${c.reason}`);
  assert.equal(c.next, rr.next);
}

// network down -> the network reason, not a generic error; its next step
// says to check the connection.
{
  const c = check(rows.find((r) => r.agent === "antigravity"), "limits readable");
  assert.equal(c.ok, false);
  const rr = reasonFor("network", { agent: "Antigravity" });
  assert.equal(c.reason, rr.reason);
  assert.equal(c.next, rr.next);
  assert.doesNotMatch(c.reason, /generic|unknown/i);
}

// setting off -> the sandbox refusal is the keyring opt-in, and the next
// step names the exact Settings switch.
{
  const c = check(rows.find((r) => r.agent === "copilot"), "sandbox ready");
  assert.equal(c.ok, false);
  const rr = reasonFor("keyring-optin", { agent: "Copilot", setting: "Copilot: pass only its own login into the sandbox" });
  assert.equal(c.reason, rr.reason);
  assert.equal(c.next, rr.next);
  assert.match(c.next, /Settings/);
}

// negative: "provider network policy blocks reads" is ordinary text — the
// line must NOT claim a network failure.
{
  const c = check(rows.find((r) => r.agent === "kilo"), "limits readable");
  assert.equal(c.ok, false);
  const net = reasonFor("network", { agent: "Kilo Code" });
  assert.notEqual(c.reason, net.reason, "ordinary 'network' text is not the network reason");
  assert.notEqual(c.next, net.next);
  assert.equal(c.reason, reasonFor("cant-read", { agent: "Kilo Code" }).reason);
  assert.ok(c.next.trim() !== "");
}

// grey lines (devin has no record) still carry a reason and a next step.
{
  const devin = rows.find((r) => r.agent === "devin");
  for (const name of ["signed in", "limits readable", "plan", "models"]) {
    const c = check(devin, name);
    assert.equal(c.ok, "grey", `${name} greys with no record`);
    assert.ok(c.reason.trim() !== "", `${name}: grey reason`);
    assert.ok(c.next.trim() !== "", `${name}: grey next step`);
  }
}

// The printed report shows the next step on non-ok lines.
{
  const report = formatReport(rows);
  assert.match(report, /→ next step:/, "report prints a next step");
  assert.ok(report.includes("check your connection; it retries by itself"), "network next step printed");
  assert.ok(report.includes("Constance doctor"), "header intact");
}

// A probe that throws a network error greys with the network reason, not a
// generic "probe failed".
{
  const throwing = realProbes({ home, data: {}, which: () => null, run: () => ({ status: 1, stdout: "" }) });
  throwing.signedIn = () => { throw new Error("getaddrinfo EAI_AGAIN usage.example.com"); };
  const c = check(doctor(throwing)[0], "signed in");
  assert.equal(c.ok, "grey");
  assert.equal(c.reason, reasonFor("network", { agent: "Claude Code" }).reason);
  assert.equal(c.next, reasonFor("network", { agent: "Claude Code" }).next);
}

console.log("constance-doctor.reasons: tests passed");
