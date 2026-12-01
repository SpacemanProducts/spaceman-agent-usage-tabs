// Tests for bin/devin-model.mjs's probe wrapper, pickDevinModelProbed: before
// the pick switches Devin to a model different from the one it last used
// successfully, the new model must pass chooseModel's probe. The probe is
// always a fake here — no real CLI, HOME, keyring or network is touched. HOME
// points at a mktemp dir and XDG_STATE_HOME is dropped, per the job rules.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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
const { launchCommand } = await import("./constance-agents.mjs");
const { PROBE_PROMPT } = await import("./constance-modelprobe.mjs");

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

// --- the real probe runs sandboxed ----------------------------------------
// No `probe` injected: pickDevinModelProbed falls back to the default, which
// runs `devin` through probeModel -> devinProbeRun -> sandboxLaunch -> bwrap.
// A fake `devin` and a fake `bwrap` on PATH record their argv, so the test
// sees the real launch shape without a real CLI, home, keyring or sandbox.
// The env vars that carry the log paths use the CONSTANCE_ prefix so they
// survive sandboxEnv's allowlist into the fake bwrap's environment.
{
  const fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), "devin-model-probe-bin-"));
  const bwrapLog = path.join(fakeBin, "bwrap.argv");
  const devinLog = path.join(fakeBin, "devin.log");
  fs.writeFileSync(path.join(fakeBin, "bwrap"), `#!/bin/sh
printf '%s\\n' "$*" >> "$CONSTANCE_PROBE_BWRAP_LOG"
dir=""
prev=""
for a in "$@"; do
  [ "$prev" = "--chdir" ] && dir="$a"
  prev="$a"
done
[ -n "$dir" ] && cd "$dir" 2>/dev/null
while [ $# -gt 0 ] && [ "$1" != "--" ]; do shift; done
[ "$1" = "--" ] && shift
[ $# -gt 0 ] && exec "$@"
exit 0
`);
  fs.writeFileSync(path.join(fakeBin, "devin"), `#!/bin/sh
{
  echo "cwd=$(pwd)"
  echo "files=$(ls -A)"
  echo "args=$*"
} >> "$CONSTANCE_PROBE_DEVIN_LOG"
echo OK
`);
  fs.chmodSync(path.join(fakeBin, "bwrap"), 0o755);
  fs.chmodSync(path.join(fakeBin, "devin"), 0o755);

  const oldPath = process.env.PATH;
  const oldBw = process.env.CONSTANCE_PROBE_BWRAP_LOG;
  const oldDv = process.env.CONSTANCE_PROBE_DEVIN_LOG;
  process.env.PATH = `${fakeBin}:${oldPath}`;
  process.env.CONSTANCE_PROBE_BWRAP_LOG = bwrapLog;
  process.env.CONSTANCE_PROBE_DEVIN_LOG = devinLog;
  let r;
  try {
    r = await pickDevinModelProbed({ ...base, lastWorking: "swe-2-flash-medium" });
  } finally {
    process.env.PATH = oldPath;
    if (oldBw === undefined) delete process.env.CONSTANCE_PROBE_BWRAP_LOG; else process.env.CONSTANCE_PROBE_BWRAP_LOG = oldBw;
    if (oldDv === undefined) delete process.env.CONSTANCE_PROBE_DEVIN_LOG; else process.env.CONSTANCE_PROBE_DEVIN_LOG = oldDv;
  }
  assert.equal(r.model, "swe-2-1", "the sandboxed probe passed, so Devin switched");

  const bwLines = fs.existsSync(bwrapLog) ? fs.readFileSync(bwrapLog, "utf8").split("\n").filter(Boolean) : [];
  const launchLine = bwLines.find((l) => l.includes("--chdir") && l.includes("devin"));
  assert.ok(launchLine, "the probe went through the sandbox: a bwrap argv with --chdir and devin was recorded");
  for (const flag of ["--ro-bind", "--tmpfs", "--unshare-pid", "--die-with-parent"]) {
    assert.ok(launchLine.includes(flag), `the sandbox argv carries ${flag}`);
  }
  const tokens = launchLine.split(" ");
  const chdir = tokens[tokens.indexOf("--chdir") + 1];
  assert.ok(chdir && chdir.startsWith(os.tmpdir()), "the probe project folder is a fresh temp dir");
  assert.equal(fs.existsSync(chdir), false, "the temp project folder is removed afterwards");
  const tmpBind = tokens[tokens.indexOf("--bind") + 1];
  assert.ok(tmpBind && tmpBind.startsWith(os.tmpdir()) && fs.existsSync(tmpBind) === false,
    "the job tmp is a second fresh temp dir, removed afterwards");

  const dlines = fs.existsSync(devinLog) ? fs.readFileSync(devinLog, "utf8").split("\n").filter(Boolean) : [];
  const field = (k) => dlines.find((l) => l.startsWith(`${k}=`))?.slice(k.length + 1);
  assert.equal(field("cwd"), chdir, "devin ran with the temp project dir as its cwd");
  // protectedBinds makes <proj>/.constance read-only before launch; nothing
  // else may be in the fresh project dir.
  const files = String(field("files") ?? "").split(" ").filter(Boolean);
  assert.ok(files.every((f) => f === ".constance"), `the project dir held only .constance, got: ${field("files")}`);
  const expected = launchCommand("devin", PROBE_PROMPT, { model: "swe-2-1" });
  assert.equal(field("args"), expected.slice(1).join(" "),
    "devin got exactly a Devin job's argv — no extra permission flags");

  fs.rmSync(fakeBin, { recursive: true, force: true });
}

fs.rmSync(fakeHome, { recursive: true, force: true });
console.log("devin-model.probe: tests passed");