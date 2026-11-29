// Tests for bin/constance-doctor-probes.mjs: the real probe implementations
// behind constance-doctor.mjs's doctor(). which/run are injected or exercised
// against a mktemp PATH — no real agent CLI, no network, no real home folder.
// The mktemp HOME below is only a guard so nothing here can ever touch it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const mktemp = (prefix) => {
  try { return fs.mkdtempSync(path.join("/var/tmp", prefix)); } catch { return fs.mkdtempSync(path.join("/tmp", prefix)); }
};
const home = mktemp("constance-doctor-probes-home-");
const scratch = mktemp("constance-doctor-probes-");
const temps = [home, scratch];
process.env.HOME = home;

const { realProbes } = await import("./constance-doctor-probes.mjs");
const { AGENTS, doctor } = await import("./constance-doctor.mjs");

try {
  // --- injected which: returns a path or null, passed straight through ---
  {
    const probes = realProbes({ home, which: (bin) => (bin === "grok" ? "/x/grok" : null) });
    assert.equal(probes.which("grok"), "/x/grok");
    assert.equal(probes.which("codex"), null);
  }

  // --- version(): first stdout line of run(), null on any failure ---
  {
    const v = (run) => realProbes({ home, run }).version("grok");
    assert.equal(v(() => ({ status: 0, stdout: "grok 1.2\nmore" })), "grok 1.2");
    assert.equal(v(() => ({ status: 1, stdout: "grok 1.2\n" })), null, "non-zero exit");
    assert.equal(v(() => ({ error: new Error("x"), stdout: "" })), null, "spawn error");
    assert.equal(v(() => { throw new Error("boom"); }), null, "throwing run");
    assert.equal(v(() => ({ status: 0, stdout: "" })), null, "empty stdout");
    assert.equal(v(() => ({ status: 0, stdout: "\n" })), null, "blank stdout");
    assert.equal(v(() => "v9\n"), "v9", "a plain stdout string works too");
  }

  // --- default which: executable file on PATH wins; dirs and non-executables don't ---
  {
    const binDir = path.join(scratch, "bin");
    const otherDir = path.join(scratch, "other");
    fs.mkdirSync(binDir); fs.mkdirSync(otherDir);
    const exe = path.join(binDir, "fakegrok");
    fs.writeFileSync(exe, "#!/bin/sh\n", { mode: 0o755 });
    const noExec = path.join(otherDir, "fakekilo");
    fs.writeFileSync(noExec, "not executable", { mode: 0o644 });
    fs.mkdirSync(path.join(otherDir, "fakedevin")); // a directory of the same name
    const oldPath = process.env.PATH;
    process.env.PATH = `${binDir}:${otherDir}:${oldPath}`;
    try {
      const probes = realProbes({ home }); // no `which` injected -> defaultWhich
      assert.equal(probes.which("fakegrok"), exe, "first PATH hit, executable file");
      assert.equal(probes.which("fakekilo"), null, "non-executable file doesn't count");
      assert.equal(probes.which("fakedevin"), null, "a directory doesn't count");
      assert.equal(probes.which("definitely-not-a-real-bin-xyz"), null, "miss -> null");
    } finally {
      process.env.PATH = oldPath;
    }
  }

  // --- data shapes: {agents:[...]}, a plain array and an {id:record} map agree ---
  const rec = {
    id: "grok",
    signedIn: true,
    limits: [{ name: "a" }, { name: "b" }],
    plan: "SuperGrok",
    models: ["grok-4", "grok-4-fast"],
  };
  {
    const shapes = [
      { agents: [rec] },
      [rec],
      { grok: rec },
      { agents: { grok: rec } },
    ];
    for (const data of shapes) {
      const probes = realProbes({ home, data });
      assert.deepEqual(probes.signedIn("grok"), { ok: true, why: "signed in" }, JSON.stringify(data).slice(0, 40));
      assert.equal(probes.limits("grok").readable, true);
      assert.equal(probes.plan("grok").name, "SuperGrok");
      assert.equal(probes.models("grok").count, 2);
    }
  }

  // --- signedIn: true -> ok, false + status -> ok:false with that status, missing -> null ---
  {
    const data = { agents: [
      { id: "grok", signedIn: true },
      { id: "codex", signedIn: false, status: "Not signed in." },
    ] };
    const probes = realProbes({ home, data });
    assert.deepEqual(probes.signedIn("grok"), { ok: true, why: "signed in" });
    assert.deepEqual(probes.signedIn("codex"), { ok: false, why: "Not signed in." });
    const missing = probes.signedIn("nosuchagent");
    assert.equal(missing.ok, null, "no record -> grey");
    assert.match(missing.why, /no data\.json record/);
  }

  // --- limits: cantRead -> false, unsure -> null, N limits -> readable ---
  {
    const data = { agents: [
      { id: "grok", cantRead: "login expired" },
      { id: "codex", unsure: "collector unsure" },
      { id: "devin", limits: [{}, {}] },
    ] };
    const probes = realProbes({ home, data });
    const cant = probes.limits("grok");
    assert.equal(cant.readable, false);
    assert.equal(cant.why, "login expired");
    assert.equal(probes.limits("codex").readable, null, "unsure -> grey");
    const two = probes.limits("devin");
    assert.equal(two.readable, true);
    assert.equal(two.why, "2 limits reported");
  }

  // --- plan: planDetect wins, then plain plan, never guessed ---
  {
    const data = { agents: [
      { id: "grok", planDetect: { known: true, name: "Google AI Ultra" } },
      { id: "codex", planDetect: { known: false, why: "tier not reported" } },
      { id: "devin", plan: "Max" },
    ] };
    const probes = realProbes({ home, data });
    assert.deepEqual(probes.plan("grok"), { name: "Google AI Ultra", why: "" });
    assert.deepEqual(probes.plan("codex"), { name: "", why: "tier not reported" });
    assert.deepEqual(probes.plan("devin"), { name: "Max", why: "" });
    assert.equal(probes.plan("nosuchagent").name, "", "no record -> empty name");
  }

  // --- models: count of the record's models list ---
  {
    const data = { agents: [{ id: "kilo", models: ["m1", "m2", "m3"] }] };
    assert.equal(realProbes({ home, data }).models("kilo").count, 3);
    assert.equal(realProbes({ home, data: { agents: [{ id: "kilo" }] } }).models("kilo").count, 0);
  }

  // --- sandbox: { ready, why }, ready is true|false|null, never throws ---
  {
    const probes = realProbes({ home, data: { agents: [{ id: "grok", signedIn: true }] } });
    const grok = probes.sandbox("grok"); // has a profile, no keyring -> ready
    assert.ok([true, false, null].includes(grok.ready), `ready is tri-state, got ${grok.ready}`);
    assert.equal(typeof grok.why, "string");
    const copilot = probes.sandbox("copilot"); // keyring agent, not opted in -> false
    assert.equal(copilot.ready, false);
    assert.match(copilot.why, /keyring/);
    const weird = probes.sandbox("nosuchagent"); // no profile -> false, must not throw
    assert.equal(weird.ready, false);
    assert.match(weird.why, /no sandbox profile/);
  }

  // --- settings as JSON text: only constanceKeyringAgents is read ---
  {
    const asJson = JSON.stringify({ constanceKeyringAgents: ["copilot"] });
    const probes = realProbes({ home, settings: asJson });
    const r = probes.sandbox("copilot");
    assert.ok([true, false, null].includes(r.ready));
    assert.equal(typeof r.why, "string");
    // Garbage settings text parses to no opt-ins -> keyring agents stay closed.
    const bad = realProbes({ home, settings: "{not json" });
    assert.equal(bad.sandbox("copilot").ready, false);
  }

  // --- secrets never leak into any probe result ---
  {
    const secretRec = {
      id: "grok",
      signedIn: true,
      status: "Not signed in.",
      cantRead: "no",
      unsure: "no",
      limits: [{ name: "a" }],
      plan: "Pro",
      planDetect: { known: true, name: "Pro" },
      models: ["m"],
      token: "sk-SECRET",
      email: "a@b.c",
    };
    const probes = realProbes({ home, data: { agents: [secretRec] }, run: () => ({ status: 1, stdout: "" }) });
    const results = [
      probes.which("grok"), probes.version("grok"),
      probes.signedIn("grok"), probes.limits("grok"), probes.plan("grok"),
      probes.models("grok"), probes.sandbox("grok"),
    ];
    for (const r of results) {
      const s = JSON.stringify(r);
      assert.ok(!s.includes("sk-SECRET"), `token leaked: ${s}`);
      assert.ok(!s.includes("a@b.c"), `email leaked: ${s}`);
    }
  }

  // --- doctor(realProbes(...)) on fake data: one row per agent, no throw ---
  {
    const data = { agents: AGENTS.map((a) => ({ id: a.id, signedIn: true, limits: [{}], models: ["m"] })) };
    const rows = doctor(realProbes({
      home, data,
      which: () => null,
      run: () => ({ status: 1, stdout: "" }),
    }));
    assert.equal(rows.length, AGENTS.length, "one row per agent");
    for (const row of rows) {
      assert.equal(row.checks.length, 7);
      assert.equal(typeof row.ok, "boolean");
    }
  }
} finally {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
}

console.log("constance-doctor-probes: tests passed");
