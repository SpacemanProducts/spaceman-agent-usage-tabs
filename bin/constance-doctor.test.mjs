// Tests for bin/constance-doctor.mjs: the setup check Constance runs over
// the agents she may hand work to. All probes are injected — no real CLI,
// no network, no real home. The mktemp HOME below is only a guard so
// nothing here can ever touch the real one.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const mktemp = (prefix) => {
  try { return fs.mkdtempSync(path.join("/var/tmp", prefix)); } catch { return fs.mkdtempSync(path.join("/tmp", prefix)); }
};
process.env.HOME = mktemp("constance-doctor-home-");

const { AGENTS, doctor, formatReport, redact } = await import("./constance-doctor.mjs");

const CHECK_NAMES = ["installed", "version", "signed in", "limits readable", "plan", "models", "sandbox ready"];

// Every probe healthy for every agent.
const healthy = () => ({
  which: () => "/usr/bin/ok",
  version: () => "1.2.3",
  signedIn: () => ({ ok: true, why: "signed in" }),
  limits: () => ({ readable: true, why: "readable" }),
  plan: () => ({ name: "Pro", why: "" }),
  models: () => ({ count: 3, why: "" }),
  sandbox: () => ({ ready: true, why: "ready" }),
});

const check = (row, name) => row.checks.find((c) => c.name === name);

// --- shape: seven agents in AGENTS order, seven checks each in order ---
{
  const rows = doctor(healthy());
  assert.deepEqual(rows.map((r) => r.agent), AGENTS.map((a) => a.id), "one row per agent, in AGENTS order");
  assert.deepEqual(AGENTS.map((a) => a.id), ["claude", "codex", "grok", "antigravity", "copilot", "devin", "kilo"]);
  for (const row of rows) {
    assert.deepEqual(row.checks.map((c) => c.name), CHECK_NAMES, `${row.agent}: check order`);
    assert.equal(row.ok, true, `${row.agent}: all checks pass -> row ok`);
    assert.ok(row.checks.every((c) => c.ok === true), `${row.agent}: every check ok`);
  }
}

// --- missing binary: installed fails with the install fix, version greys ---
{
  const probes = healthy();
  probes.which = (bin) => (bin === "claude" ? null : "/usr/bin/ok");
  const rows = doctor(probes);
  const claude = rows.find((r) => r.agent === "claude");
  const installed = check(claude, "installed");
  assert.equal(installed.ok, false);
  assert.match(installed.fix, /claude\.ai\/install\.sh/, "install fix is the documented command");
  const version = check(claude, "version");
  assert.equal(version.ok, "grey");
  assert.match(version.detail, /not installed/);
  assert.equal(claude.ok, false, "a failed check fails the row");
}

// Kilo has no documented install command: the fix points at the docs.
{
  const probes = healthy();
  probes.which = (bin) => (bin === "kilo" ? null : "/usr/bin/ok");
  const kilo = doctor(probes).find((r) => r.agent === "kilo");
  const installed = check(kilo, "installed");
  assert.equal(installed.ok, false);
  assert.match(installed.fix, /see the agent's docs/i, "Kilo's install fix says see the agent's docs");
}

// --- signedIn false -> fail, fix names the sign-in command ---
{
  const probes = healthy();
  probes.signedIn = (id) => (id === "codex" ? { ok: false, why: "no token" } : { ok: true });
  const codex = doctor(probes).find((r) => r.agent === "codex");
  const signed = check(codex, "signed in");
  assert.equal(signed.ok, false);
  assert.equal(signed.detail, "no token");
  assert.match(signed.fix, /codex login/, "fix contains the sign-in command");
}

// --- plan name null -> grey with the why, never a guessed name ---
{
  const probes = healthy();
  probes.plan = (id) => (id === "grok" ? { name: null, why: "no credentials yet" } : { name: "Pro" });
  const grok = doctor(probes).find((r) => r.agent === "grok");
  const plan = check(grok, "plan");
  assert.equal(plan.ok, "grey", "a missing plan name is grey, not a pass or a fail");
  assert.match(plan.detail, /no credentials yet/, "grey detail carries the probe's reason");
  assert.ok(!/pro|max|free|plus|team|enterprise/i.test(plan.detail.replace(/no credentials yet/, "")), "no plan name is guessed");
  // No reason at all is still grey "unknown", never a name.
  probes.plan = () => ({ name: null });
  const row = doctor(probes).find((r) => r.agent === "claude");
  const p2 = check(row, "plan");
  assert.equal(p2.ok, "grey");
  assert.match(p2.detail, /unknown/);
  // Empty/whitespace names are not names either.
  probes.plan = () => ({ name: "   " });
  assert.equal(check(doctor(probes).find((r) => r.agent === "claude"), "plan").ok, "grey");
}

// --- missing or throwing probes -> grey, never a crash ---
{
  // No probes at all: every check greys, every row still ok.
  const rows = doctor();
  assert.equal(rows.length, AGENTS.length);
  for (const row of rows) {
    assert.ok(row.checks.every((c) => c.ok === "grey"), `${row.agent}: all grey with no probes`);
    assert.equal(row.ok, true, "grey never fails a row");
  }
  // Throwing probes go grey with the error in the detail.
  const probes = {
    which: () => { throw new Error("spawn failed"); },
    version: () => { throw new Error("boom"); },
    signedIn: () => { throw new Error("nope"); },
    limits: () => { throw new Error("down"); },
    plan: () => { throw new Error("bad"); },
    models: () => { throw new Error("worse"); },
    sandbox: () => { throw new Error("sad"); },
  };
  const row = doctor(probes)[0];
  assert.ok(row.checks.every((c) => c.ok === "grey"), "throwing probes all grey");
  assert.match(check(row, "installed").detail, /which failed: spawn failed/);
  assert.match(check(row, "signed in").detail, /signedIn failed: nope/);
  // A partial probes object greys only the missing ones.
  const partial = doctor({ which: () => "/bin/x", signedIn: () => ({ ok: true }) })[0];
  assert.equal(check(partial, "installed").ok, true);
  assert.equal(check(partial, "signed in").ok, true);
  assert.equal(check(partial, "version").ok, "grey", "missing version probe greys");
  assert.equal(check(partial, "plan").ok, "grey", "missing plan probe greys");
}

// --- sandbox failure fix follows the probe's reason ---
{
  const sandboxOf = (why) => {
    const p = healthy();
    p.sandbox = () => ({ ready: false, why });
    return doctor(p).find((r) => r.agent === "claude");
  };
  const keyring = check(sandboxOf("agent uses the keyring login"), "sandbox ready");
  assert.equal(keyring.ok, false);
  assert.match(keyring.fix, /constanceKeyringAgents/, "keyring why -> the settings opt-in fix");
  const bwrap = check(sandboxOf("bubblewrap missing"), "sandbox ready");
  assert.equal(bwrap.ok, false);
  assert.match(bwrap.fix, /bubblewrap/, "non-keyring why -> the bubblewrap fix");
  assert.ok(!/constanceKeyringAgents/.test(bwrap.fix));
  const dbus = check(sandboxOf("xdg-dbus-proxy not found"), "sandbox ready");
  assert.match(dbus.fix, /xdg-dbus-proxy/, "the dbus proxy gets its own fix");
  // Grey sandbox (unknown) never fails the row.
  const p = healthy();
  p.sandbox = () => ({ ready: null, why: "could not tell" });
  const row = doctor(p)[0];
  assert.equal(check(row, "sandbox ready").ok, "grey");
  assert.equal(row.ok, true);
}

// --- formatReport: planted secrets and private paths never survive ---
{
  const probes = healthy();
  const junk = "v9 user@example.com /home/someuser sk-abc123456789 ghp_abcdefghijklmnop0123456789 ya29.a0AfH6SMBx" +
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk" +
    "0123456789abcdef0123456789abcdef0123456789abcdef"; // 48 hex chars
  probes.version = () => junk;
  probes.plan = () => ({ name: junk });
  const report = formatReport(doctor(probes));
  for (const secret of ["user@example.com", "/home/someuser", "sk-abc123456789", "ghp_abcdefghijklmnop0123456789",
    "ya29.a0AfH6SMBx", "eyJhbGciOiJIUzI1NiJ9", "0123456789abcdef0123456789abcdef0123456789abcdef"]) {
    assert.ok(!report.includes(secret), `report leaks: ${secret.slice(0, 24)}`);
  }
  assert.ok(report.includes("[email]") || report.includes("[redacted]"), "redaction markers present");
  assert.ok(report.includes("Constance doctor"), "report header intact");
}

// --- redact() unit cases ---
{
  assert.equal(redact("mail me at dev@example.com please"), "mail me at [email] please");
  assert.equal(redact("file /home/someuser/x/y.txt"), "file ~/x/y.txt");
  assert.equal(redact("key sk-abcdef123456"), "key [redacted]");
  assert.equal(redact("pat ghp_0123456789abcdef0123"), "pat [redacted]");
  assert.equal(redact("tok ya29.a0AfH6SMBxyz"), "tok [redacted]");
  assert.equal(redact("jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "jwt [redacted]");
  assert.equal(redact("hex 0123456789abcdef0123456789abcdef"), "hex [redacted]");
  assert.equal(redact("b64 " + "A".repeat(45)), "b64 [redacted]");
  // Prose survives untouched.
  const plain = "Constance doctor — agent setup check: all checks pass";
  assert.equal(redact(plain), plain);
  assert.equal(redact(null), "");
  assert.equal(redact(undefined), "");
  assert.equal(redact(42), "42");
}

console.log("constance-doctor: tests passed");
