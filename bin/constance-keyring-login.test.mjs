// Tests for bin/constance-keyring-login.mjs. The host lookup is faked through
// deps.run, so no real secret-tool or keyring is ever touched; the last block
// runs the real defaultRun against a fake `secret-tool` stub placed first on
// PATH in a mktemp dir — still never the real keyring.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENTS, defaultRun, prepareLogin, redact } from "./constance-keyring-login.mjs";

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

  // ---------- end-to-end: real defaultRun + prepareLogin against a fake
  // `secret-tool` stub first on PATH. The stub prints a fake token for the
  // exact antigravity lookup attributes and exits 1 for anything else; it
  // records its argv so the test can prove the token never travels on argv.
  {
    const e2eRoot = fs.mkdtempSync(path.join(os.tmpdir(), "keyring-e2e-"));
    const fakeBin = path.join(e2eRoot, "bin");
    const e2eTmp = path.join(e2eRoot, "jobtmp");
    const argvLog = path.join(e2eRoot, "argv.log");
    const e2eToken = "e2e-fake-token-9f8e7d6c";
    fs.mkdirSync(fakeBin, { recursive: true });
    fs.mkdirSync(e2eTmp, { recursive: true });
    const stubPath = path.join(fakeBin, "secret-tool");
    fs.writeFileSync(stubPath, [
      "#!/bin/sh",
      `printf '%s\\n' "$@" > ${JSON.stringify(argvLog)}`,
      'if [ "$1" = lookup ] && [ "$2" = service ] && [ "$3" = gemini ] && [ "$4" = username ] && [ "$5" = antigravity ] && [ "$#" -eq 5 ]; then',
      `  printf '%s\\n' ${JSON.stringify(e2eToken)}`,
      "  exit 0",
      "fi",
      "exit 1",
      "",
    ].join("\n"), { mode: 0o755 });
    fs.chmodSync(stubPath, 0o755);

    const savedPath = process.env.PATH;
    process.env.PATH = fakeBin + path.delimiter + savedPath;
    try {
      // defaultRun itself: stdout carries the secret, argv only the attributes.
      const attrs = AGENTS.antigravity.lookup.flatMap(([k, v]) => [k, v]);
      assert.equal(defaultRun(attrs), e2eToken + "\n");

      const logged = fs.readFileSync(argvLog, "utf8");
      assert.ok(logged.includes("lookup") && logged.includes("gemini") && logged.includes("antigravity"), "argv holds lookup attributes");
      assert.ok(!logged.includes(e2eToken), "the token never appears on secret-tool argv");
      assert.throws(() => defaultRun(["service", "not-gemini"]), "stub exits 1 on wrong attributes");

      // Full prepareLogin with no deps.run: the real defaultRun is used.
      const r = prepareLogin({ agent: "antigravity", settings: on("antigravity"), jobTmp: e2eTmp });
      assert.equal(r.ok, true);
      assert.equal(r.files.length, 1);
      const p = r.files[0];
      assert.equal(path.dirname(p), e2eTmp);
      assert.equal(fs.readFileSync(p, "utf8"), e2eToken, "0600 file holds the looked-up secret");
      assert.equal(fs.statSync(p).mode & 0o777, 0o600);
      assert.equal(r.dest, "$HOME/.gemini/antigravity-cli/antigravity-oauth-token", "file delivery carries the sandbox dest");
      assert.equal(AGENTS.antigravity.dest, r.dest);
      assert.ok(!fs.readFileSync(argvLog, "utf8").includes(e2eToken), "token still absent from argv after prepareLogin");
      r.cleanup();
      assert.ok(!fs.existsSync(p), "cleanup unlinks the file");
      r.cleanup(); // safe twice
    } finally {
      process.env.PATH = savedPath;
      fs.rmSync(e2eRoot, { recursive: true, force: true });
    }
  }

  console.log("constance-keyring-login: tests passed");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}