// Tests for bin/constance-keyring-login.mjs. The host lookup is faked through
// deps.run, so no real secret-tool or keyring is ever touched. A separate job
// adds the fake-secret-tool integration pass (spawning a real `secret-tool`
// stub on PATH); this file covers the module's own logic.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENTS, prepareLogin, redact } from "./constance-keyring-login.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "keyring-login-"));
const jobTmp = path.join(root, "jobtmp");
fs.mkdirSync(jobTmp, { recursive: true });

const on = (agent) => ({ constanceKeyringLogin: { [agent]: true } });
const secret = "s3cr3t-value";
const fakeRun = (value = secret) => {
  const fn = (attrs) => { fn.lastAttrs = attrs; return value + "\n"; };
  return fn;
};

try {
  // ---------- AGENTS table ----------
  for (const id of ["copilot", "cursor", "antigravity"]) {
    assert.ok(Object.hasOwn(AGENTS, id), `AGENTS.${id} exists`);
    const e = AGENTS[id];
    assert.equal(e.verified, false, `${id} is a placeholder (verified:false)`);
    assert.ok(Array.isArray(e.lookup) && e.lookup.length, `${id}.lookup is a non-empty array`);
    for (const pair of e.lookup) {
      assert.ok(Array.isArray(pair) && pair.length === 2, `${id}.lookup pair is [key, value]`);
    }
    assert.ok(["env", "file", null].includes(e.deliver), `${id}.deliver is env|file|null`);
    if (e.deliver === "env") assert.ok(e.envName, `${id} env delivery names an env var`);
    if (e.deliver === "file") assert.ok(e.fileName, `${id} file delivery names a file`);
    assert.equal(typeof e.note, "string", `${id}.note is a string`);
  }

  // ---------- redact ----------
  assert.equal(redact("token=" + secret + " end", secret), "token=[redacted] end");
  assert.equal(redact(secret + secret, secret), "[redacted][redacted]");
  assert.equal(redact("nothing here", secret), "nothing here");
  assert.equal(redact("keep", ""), "keep");
  assert.equal(redact("keep", null), "keep");
  assert.equal(redact(null, secret), "");

  // ---------- off by default ----------
  assert.equal(prepareLogin({ agent: "copilot", settings: {}, jobTmp, deps: { run: fakeRun() } }).ok, false);
  assert.equal(prepareLogin({ agent: "copilot", settings: { constanceKeyringLogin: { copilot: false } }, jobTmp, deps: { run: fakeRun() } }).ok, false);
  assert.equal(prepareLogin({ agent: "copilot", jobTmp, deps: { run: fakeRun() } }).ok, false);

  // ---------- unknown agent ----------
  const unknown = prepareLogin({ agent: "nope", settings: on("nope"), jobTmp, deps: { run: fakeRun() } });
  assert.equal(unknown.ok, false);
  assert.match(unknown.reason, /unknown keyring-login agent/);

  // ---------- deliver:null returns a clear reason, never a fake ----------
  // No current agent has deliver:null; simulate one by overriding the table
  // entry for the duration of the check, then restore it.
  {
    const saved = AGENTS.antigravity.deliver;
    AGENTS.antigravity.deliver = null;
    try {
      const noDeliver = prepareLogin({ agent: "antigravity", settings: on("antigravity"), jobTmp, deps: { run: fakeRun() } });
      assert.equal(noDeliver.ok, false);
      assert.match(noDeliver.reason, /cannot take a antigravity login this way/);
      assert.ok(!noDeliver.env || Object.keys(noDeliver.env).length === 0, "no fake env for a null-delivery agent");
      assert.equal(noDeliver.files.length, 0, "no fake file for a null-delivery agent");
    } finally {
      AGENTS.antigravity.deliver = saved;
    }
  }

  // ---------- env delivery ----------
  {
    const run = fakeRun();
    const r = prepareLogin({ agent: "copilot", settings: on("copilot"), jobTmp, deps: { run } });
    assert.equal(r.ok, true);
    assert.equal(r.env.COPILOT_GITHUB_TOKEN, secret);
    assert.equal(r.files.length, 0);
    assert.equal(typeof r.cleanup, "function");
    r.cleanup(); r.cleanup(); // safe twice
    // lookup received the flattened attribute pairs
    assert.deepEqual(run.lastAttrs, AGENTS.copilot.lookup.flatMap(([k, v]) => [k, v]));
  }

  // ---------- env delivery (cursor) ----------
  {
    const run = fakeRun();
    const r = prepareLogin({ agent: "cursor", settings: on("cursor"), jobTmp, deps: { run } });
    assert.equal(r.ok, true);
    assert.equal(r.env.CURSOR_AUTH_TOKEN, secret);
    assert.equal(r.files.length, 0);
    assert.deepEqual(run.lastAttrs, AGENTS.cursor.lookup.flatMap(([k, v]) => [k, v]));
  }

  // ---------- file delivery (antigravity) ----------
  {
    const r = prepareLogin({ agent: "antigravity", settings: on("antigravity"), jobTmp, deps: { run: fakeRun() } });
    assert.equal(r.ok, true);
    assert.equal(r.files.length, 1);
    const p = r.files[0];
    assert.equal(path.dirname(p), jobTmp);
    assert.equal(path.basename(p), AGENTS.antigravity.fileName);
    assert.equal(fs.readFileSync(p, "utf8"), secret, "file holds the secret");
    assert.equal(fs.statSync(p).mode & 0o777, 0o600, "file is 0600");
    r.cleanup();
    assert.ok(!fs.existsSync(p), "cleanup unlinks the file");
    r.cleanup(); // safe twice, no throw
  }

  // ---------- 'wx' refuses an existing file ----------
  {
    const existing = path.join(jobTmp, AGENTS.antigravity.fileName);
    fs.writeFileSync(existing, "old");
    const r = prepareLogin({ agent: "antigravity", settings: on("antigravity"), jobTmp, deps: { run: fakeRun() } });
    assert.equal(r.ok, false, "refuses to clobber an existing login file");
    assert.equal(fs.readFileSync(existing, "utf8"), "old", "existing file untouched");
    fs.unlinkSync(existing);
  }

  // ---------- bad jobTmp for file delivery ----------
  {
    const missing = path.join(root, "nope");
    assert.equal(prepareLogin({ agent: "antigravity", settings: on("antigravity"), jobTmp: missing, deps: { run: fakeRun() } }).ok, false);
    const file = path.join(root, "afile");
    fs.writeFileSync(file, "x");
    const r = prepareLogin({ agent: "antigravity", settings: on("antigravity"), jobTmp: file, deps: { run: fakeRun() } });
    assert.equal(r.ok, false, "jobTmp that is not a directory is refused");
    assert.match(r.reason, /not a directory/);
  }

  // ---------- lookup failure never leaks the secret ----------
  {
    const boom = () => { throw new Error("secret-tool: " + secret); };
    const r = prepareLogin({ agent: "copilot", settings: on("copilot"), jobTmp, deps: { run: boom } });
    assert.equal(r.ok, false);
    assert.match(r.reason, /keyring lookup failed for copilot/);
    assert.ok(!r.reason.includes(secret), "reason never contains the secret");
    assert.ok(!JSON.stringify(r).includes(secret), "result never contains the secret");
  }

  // ---------- empty secret is a failure ----------
  {
    const r = prepareLogin({ agent: "copilot", settings: on("copilot"), jobTmp, deps: { run: () => "\n" } });
    assert.equal(r.ok, false);
    assert.match(r.reason, /returned no secret/);
  }

  console.log("constance-keyring-login: tests passed");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}