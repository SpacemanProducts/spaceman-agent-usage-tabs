// constance-handouts.keyringdest.test.mjs — an Antigravity handout with
// settings.json constanceKeyringLogin.antigravity === true prepares the login
// on the host (the test's _setPrepareLogin fake, never the real keyring) and
// launchJob() hands sandboxLaunch() a { path, dest } file entry. The bwrap argv
// the fake `bwrap` records must bind that tmp file read-only at
// <home>/.gemini/antigravity-cli/antigravity-oauth-token, and the token
// contents must appear nowhere in argv. Runs against mktemp dirs only.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-keyringdest-"));
const home = path.join(root, "home");
const proj = path.join(root, "proj");
const jobTmpRoot = path.join(root, "jobtmp");
const proc = path.join(root, "proc");
const bin = path.join(home, ".local", "bin");
const tabs = path.join(home, ".local", "state", "omarchy", "agent-usage-tabs");
const capture = path.join(root, "bwrap.jsonl");
for (const d of [home, proj, jobTmpRoot, proc, bin, tabs]) fs.mkdirSync(d, { recursive: true });

// The fake world exists before constance-ctx reads HOME/XDG_STATE_HOME: HOME is
// this scratch home, XDG_STATE_HOME is unset, and TMPDIR/CONSTANCE_PROC point at
// scratch too, so no real home, state dir, keyring or /proc is touched.
process.env.HOME = home;
delete process.env.XDG_STATE_HOME;
delete process.env.XDG_DATA_HOME;
delete process.env.XDG_CONFIG_HOME;
delete process.env.XDG_CACHE_HOME;
delete process.env.XDG_RUNTIME_DIR;
process.env.TMPDIR = jobTmpRoot;
process.env.CONSTANCE_PROC = proc;
process.env.CONSTANCE_RAMP_GAP_MS = "0";
delete process.env.CONSTANCE_INSTANCE;
process.env.PATH = `${bin}:${process.env.PATH || ""}`;

fs.writeFileSync(path.join(proc, "loadavg"), "0.10 0.50 0.50 1/500 999\n");
fs.writeFileSync(path.join(proc, "meminfo"), "MemTotal:       33554432 kB\nMemFree:        20971520 kB\nMemAvailable:   20971520 kB\n");

// The fake bwrap records every invocation's argv as one JSON line and exits 0,
// so launchJob's spawn finishes without a real namespace or the real agent.
fs.writeFileSync(path.join(bin, "bwrap"), `#!/usr/bin/env node
import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(capture)}, JSON.stringify(process.argv.slice(2)) + "\\n");
`, { mode: 0o755 });

// judgeAll probes each opted-in keyring agent's login lookup ONCE with the
// real secret-tool (keyringRun is not injected on this path). A fake
// secret-tool on the stub PATH — first, ahead of the real one — answers the
// antigravity lookup with a dummy value and fails everything else, so the
// probe sees a readable login while the real keyring is never touched.
fs.writeFileSync(path.join(bin, "secret-tool"), [
  "#!/bin/sh",
  'if [ "$1" = "lookup" ]; then shift; fi',
  'case "$*" in',
  '  "service gemini username antigravity") printf \'%s\\n\' "fake-agy-oauth-probe"; exit 0 ;;',
  "  *) exit 1 ;;",
  "esac",
  "",
].join("\n"), { mode: 0o755 });

execFileSync("git", ["init", "-q"], { cwd: proj });

fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({
  constancePractice: false,
  constanceFirstRunDone: true,
  constanceBrain: "claude",
  constanceBrainConfirmed: true,
  constanceKeyringLogin: { antigravity: true },
}));
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({
  generatedAt: Date.now(),
  agents: [{
    id: "antigravity",
    name: "Antigravity",
    installed: true,
    signedIn: true,
    limits: [{ title: "Weekly", percent: 0.1 }],
  }],
}));

const SECRET = "agy-oauth-secret-0123456789abcdef";
const DEST = "$HOME/.gemini/antigravity-cli/antigravity-oauth-token";
let prepared = null;

const launchArgs = async () => {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    try {
      for (const line of fs.readFileSync(capture, "utf8").trim().split("\n").filter(Boolean)) {
        const a = JSON.parse(line);
        if (a.includes("--chdir")) return a;
      }
    } catch {}
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error("the fake bwrap never recorded a launch argv");
};

let H;
try {
  H = await import("./constance-handouts.mjs");
  const { store } = await import("./constance-ctx.mjs");
  const { bwrapWorks } = await import("./constance-sandbox.mjs");

  // Prime the bwrap probe now, then clear its argv line: the launch below is
  // the only --chdir invocation left in the capture.
  assert.equal(bwrapWorks(), true, "the fake bwrap passes the namespace probe");
  fs.writeFileSync(capture, "");

  H._setPrepareLogin((arg) => {
    assert.equal(arg.agent, "antigravity");
    assert.equal(arg.settings?.constanceKeyringLogin?.antigravity, true, "the opted-in setting reached prepareLogin");
    const file = path.join(arg.jobTmp, "antigravity-oauth-token");
    fs.writeFileSync(file, `${SECRET}\n`, { mode: 0o600 });
    prepared = { file, real: fs.realpathSync(file), dest: DEST };
    return { ok: true, env: {}, files: [file], dest: DEST };
  });

  store.update((s) => { s.goal = { id: "g1", dir: proj, status: "running", startedAt: Date.now() }; s.next = 10; });
  const r = H.handOut({ agent: "antigravity", task: "check the keyring login bind", files: [], routing: { why: "test" } });
  const job = store.read().jobs.find((j) => j.id === r.job.id);
  assert.equal(job.status, "running", "the handout launched");
  assert.equal(job.sandboxLevel, "strict", "the standard sandbox level applied");

  const a = await launchArgs();
  assert.ok(prepared, "prepareLogin ran for the antigravity job");
  const expectedDest = path.join(path.resolve(home), ".gemini", "antigravity-cli", "antigravity-oauth-token");
  const roBinds = [];
  for (let i = 0; i < a.length; i++) if (a[i] === "--ro-bind") roBinds.push([a[i + 1], a[i + 2]]);
  assert.ok(roBinds.some(([src, dst]) => src === prepared.real && dst === expectedDest),
    `expected --ro-bind ${prepared.real} ${expectedDest}; argv: ${a.join(" ")}`);
  assert.ok(!roBinds.some(([, dst]) => dst === "/tmp/antigravity-oauth-token"), "the dest entry did not also land at /tmp/<name>");
  const flat = a.join(" ");
  assert.ok(!flat.includes(SECRET), "the token contents are nowhere in the bwrap argv");
  assert.ok(!a.includes("--setenv") && !a.includes("--clearenv"), "no env-expanding bwrap flags");
} finally {
  if (H) H._setPrepareLogin();
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-handouts.keyringdest: tests passed");
