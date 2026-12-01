// constance-keyring.fakehome.test.mjs — keyring-login handoff end to end in a
// mktemp fake home. The REAL prepareLogin runs with its real defaultRun against
// a fake `secret-tool` placed first on PATH inside the fake home (never the
// real keyring, never a real dbus), then the REAL sandboxArgs/sandboxLaunch
// argv runs under REAL bwrap. The fake home's tree — names, sizes, mtimes — is
// snapshotted before and after: a login file bound at a dest that does not
// exist yet must never make bwrap create an empty file (or folder) in home.
// Copilot and Cursor deliver env vars; Antigravity delivers its oauth token
// file at $HOME/.gemini/antigravity-cli/antigravity-oauth-token. Each probe
// inside the box must see exactly its own secret.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { prepareLogin } from "./constance-keyring-login.mjs";
import { sandboxLaunch, bwrapWorks } from "./constance-sandbox.mjs";

const SECRETS = {
  copilot: "fake-copilot-login-7d6c5b4a",
  cursor: "fake-cursor-login-1a2b3c4d",
  antigravity: "fake-agy-oauth-9e8f7d6c",
};

const base = fs.mkdtempSync(path.join(os.tmpdir(), "constance-fakehome-"));
const home = path.join(base, "home");
const proj = path.join(base, "proj");
const fakebin = path.join(home, "bin");
fs.mkdirSync(proj, { recursive: true });
fs.mkdirSync(fakebin, { recursive: true });

// The secrets live outside home (the stub sources them) so the fake home's
// own files never contain a delivered secret — homeHasSecret stays honest.
const secretsFile = path.join(base, "fake-secrets.sh");
fs.writeFileSync(secretsFile,
  `FAKE_COPILOT='${SECRETS.copilot}'\nFAKE_CURSOR='${SECRETS.cursor}'\nFAKE_AGY='${SECRETS.antigravity}'\n`);

// The fake secret service: answers only the three agents' exact lookup
// attribute pairs, exits 1 for anything else. It lives inside the fake home
// and is only ever found through the PATH this test sets — the real
// secret-tool/keyring is never consulted.
fs.writeFileSync(path.join(fakebin, "secret-tool"), [
  "#!/bin/sh",
  `. ${JSON.stringify(secretsFile)}`,
  'if [ "$1" = "lookup" ]; then shift; fi',
  'case "$*" in',
  '  "service copilot-cli") printf \'%s\\n\' "$FAKE_COPILOT"; exit 0 ;;',
  '  "service cursor-credentials account cursor-user") printf \'%s\\n\' "$FAKE_CURSOR"; exit 0 ;;',
  '  "service gemini username antigravity") printf \'%s\\n\' "$FAKE_AGY"; exit 0 ;;',
  "  *) exit 1 ;;",
  "esac",
  "",
].join("\n"), { mode: 0o755 });
fs.chmodSync(path.join(fakebin, "secret-tool"), 0o755);

// Every writable profile folder the three agents get, created up front so the
// only thing the launches could possibly add is the bug itself. Antigravity's
// .gemini/settings.json exists on purpose: without it the profile's missing-ro
// mask would already cover .gemini and hide the bug.
for (const d of [
  ".gemini", ".config/antigravity",
  ".copilot", ".cache/copilot",
  ".cursor", ".config/cursor", ".local/share/cursor-agent", ".local/state/cursor", ".cache/cursor-compile-cache",
]) fs.mkdirSync(path.join(home, d), { recursive: true });
fs.writeFileSync(path.join(home, ".gemini", "settings.json"), "{}\n");

// names + sizes + mtimes of everything under dir, as a flat sorted list.
function snapshot(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name);
      const st = fs.lstatSync(p);
      const rel = path.relative(dir, p);
      if (st.isDirectory()) { out.push(`${rel}/ dir`); walk(p); }
      else if (st.isFile()) out.push(`${rel} file ${st.size} ${st.mtimeMs}`);
      else out.push(`${rel} other`);
    }
  };
  walk(dir);
  return out;
}

// No file inside home may ever contain a delivered secret.
function homeHasSecret() {
  const walk = (d) => {
    for (const name of fs.readdirSync(d)) {
      const p = path.join(d, name);
      const st = fs.lstatSync(p);
      if (st.isDirectory()) { if (walk(p)) return true; }
      else if (st.isFile() && st.size < 1e6) {
        const text = fs.readFileSync(p, "utf8");
        for (const s of Object.values(SECRETS)) if (text.includes(s)) return true;
      }
    }
    return false;
  };
  return walk(home);
}

// Same env/file mapping launchJob applies to prepareLogin's result
// (constance-handouts.mjs): prep.dest becomes each entry's dest.
const asLogin = (prep) => ({
  env: prep.env ?? {},
  files: (prep.files ?? []).map((f) => {
    if (typeof f === "string") return { path: f, dest: prep.dest ?? null };
    if (f && typeof f === "object" && !Array.isArray(f)) return { ...f, dest: f.dest ?? prep.dest ?? null };
    return f;
  }),
});

const PROBES = {
  copilot: 'printf %s "$COPILOT_GITHUB_TOKEN"',
  cursor: 'printf %s "$CURSOR_AUTH_TOKEN"',
  antigravity: 'cat "$HOME/.gemini/antigravity-cli/antigravity-oauth-token"',
};

const savedEnv = {};
for (const k of ["PATH", "XDG_STATE_HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"]) {
  savedEnv[k] = process.env[k];
}

const before = snapshot(home);
try {
  // No XDG dirs at all: nothing state-dir-ish can leak into or out of home.
  for (const k of ["XDG_STATE_HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"]) delete process.env[k];
  process.env.PATH = `${fakebin}${path.delimiter}${savedEnv.PATH || "/usr/bin:/bin"}`;

  const env = { HOME: home, PATH: process.env.PATH, LANG: "C.UTF-8" };
  const settings = (agent) => ({ constanceKeyringLogin: { [agent]: true } });

  for (const agent of ["copilot", "cursor", "antigravity"]) {
    const tmp = fs.mkdtempSync(path.join(base, `job-${agent}-`));
    const prep = prepareLogin({ agent, settings: settings(agent), jobTmp: tmp });
    assert.equal(prep.ok, true, `${agent} prepareLogin: ${prep.reason || "ok"}`);
    const login = asLogin(prep);
    try {
      if (!bwrapWorks()) {
        console.log(`constance-keyring.fakehome: bwrap can't run here — ${agent} launch skipped`);
        continue;
      }
      const box = sandboxLaunch(["sh", "-c", PROBES[agent]], { agent, dir: proj, tmp, env, login });
      const flat = box.cmd.join(" ");
      assert.ok(!flat.includes(SECRETS[agent]), `${agent}: secret never appears in argv`);
      const r = spawnSync(box.cmd[0], box.cmd.slice(1), { env: box.env, encoding: "utf8", timeout: 30e3 });
      assert.equal(r.status, 0, `${agent} sandbox run failed: ${r.stderr}`);
      assert.ok(r.stdout.includes(SECRETS[agent]), `${agent}: the login reached the job inside the sandbox`);
    } finally {
      prep.cleanup(); // same as the child-exit cleanup in launchJob
    }
  }
} finally {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

assert.deepEqual(snapshot(home), before,
  "the fake home's tree (names, sizes, mtimes) is unchanged by keyring-login launches");
assert.equal(homeHasSecret(), false, "no delivered secret leaked into the fake home");

fs.rmSync(base, { recursive: true, force: true });
console.log("constance-keyring.fakehome: tests passed");
