// sandboxArgs() `ro` profile paths: each is bound read-only ON TOP of the
// agent's writable folders (bwrap applies mounts in order), only when it
// exists on disk — a listed path that isn't there emits no bind. Credential
// files are never ro-bound: devin's credentials.toml and claude's
// .claude.json/.credentials.json stay covered only by their writable parent.
// Fake home/state under /var/tmp (else the system temp dir), never the real
// one; bwrap is never launched — only the argv is checked.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let base;
try { base = fs.realpathSync(fs.mkdtempSync("/var/tmp/constance-sbro-")); } catch { base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "constance-sbro-"))); }
const home = path.join(base, "home"), proj = path.join(base, "proj"), tmp = path.join(base, "tmp"), state = path.join(base, "state");
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
const { sandboxArgs } = await import("./constance-sandbox.mjs");

const put = (p, t = "x\n") => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };
const pairs = (a) => {
  const out = [];
  for (let i = 0; i < a.length; i++) if (a[i] === "--bind" || a[i] === "--ro-bind") out.push({ flag: a[i], path: a[i + 2], i });
  return out;
};
const roTargets = (a) => pairs(a).filter((b) => b.flag === "--ro-bind").map((b) => b.path);
const rwIndex = (a, p) => pairs(a).find((b) => b.flag === "--bind" && b.path === p)?.i;
const roIndex = (a, p) => pairs(a).find((b) => b.flag === "--ro-bind" && b.path === p)?.i;
const tmpfsIndex = (a, p) => a.findIndex((v, i) => v === "--tmpfs" && a[i + 1] === p);
const tmpfsPaths = (a) => { const out = []; for (let i = 0; i < a.length; i++) if (a[i] === "--tmpfs") out.push(a[i + 1]); return out; };
const env = { ...process.env, HOME: home };

try {
  for (const d of [home, proj, tmp, state]) fs.mkdirSync(d, { recursive: true });

  // --- devin: config.json and cli/_versions ro-bound over their rw parents ---
  put(path.join(home, ".config", "devin", "config.json"));
  put(path.join(home, ".local", "share", "devin", "cli", "_versions", "3000.11.3", "bin", "devin"));
  put(path.join(home, ".local", "share", "devin", "credentials.toml"));
  const devin = sandboxArgs({ agent: "devin", dir: proj, tmp, env });
  const devinCfg = path.join(home, ".config", "devin", "config.json");
  const devinVers = path.join(home, ".local", "share", "devin", "cli", "_versions");
  const devinCreds = path.join(home, ".local", "share", "devin", "credentials.toml");
  assert.ok(roTargets(devin).includes(devinCfg), "devin config.json is ro-bound");
  assert.ok(roTargets(devin).includes(devinVers), "devin cli/_versions is ro-bound");
  assert.ok(roIndex(devin, devinCfg) > rwIndex(devin, path.join(home, ".config", "devin")), "config.json ro-bind comes after its parent's rw bind");
  assert.ok(roIndex(devin, devinVers) > rwIndex(devin, path.join(home, ".local", "share", "devin")), "_versions ro-bind comes after its parent's rw bind");
  assert.ok(!roTargets(devin).includes(devinCreds), "credentials.toml is never ro-bound");

  // A listed ro path that doesn't exist emits no bind (config.json absent here).
  const home2 = path.join(base, "home2");
  fs.mkdirSync(path.join(home2, ".local", "share", "devin", "cli", "_versions"), { recursive: true });
  const devinMissing = sandboxArgs({ agent: "devin", dir: proj, tmp, env: { ...env, HOME: home2 } });
  assert.ok(!roTargets(devinMissing).some((p) => p.endsWith("config.json")), "a missing ro path emits no bind");
  assert.ok(roTargets(devinMissing).includes(path.join(home2, ".local", "share", "devin", "cli", "_versions")), "an existing ro path still binds");

  // --- claude: settings.json ro-bound; .claude.json and .credentials.json never ---
  put(path.join(home, ".claude", "settings.json"));
  put(path.join(home, ".claude", ".credentials.json"));
  put(path.join(home, ".claude.json"));
  const claude = sandboxArgs({ agent: "claude", dir: proj, tmp, env });
  const claudeSettings = path.join(home, ".claude", "settings.json");
  assert.ok(roTargets(claude).includes(claudeSettings), "claude settings.json is ro-bound");
  assert.ok(!roTargets(claude).some((p) => p.endsWith(".claude.json")), ".claude.json is never ro-bound");
  assert.ok(!roTargets(claude).some((p) => p.endsWith(".credentials.json")), ".credentials.json is never ro-bound");
  // settings.local.json and hooks are listed but were never created: no bind.
  assert.ok(!roTargets(claude).some((p) => p.endsWith("settings.local.json") || p.endsWith("/hooks")), "missing claude ro paths emit no bind");

  // --- masks (job 742): a missing ro path whose deepest existing ancestor
  // sits inside a writable bind is covered by --tmpfs, existing children bound
  // back, AFTER the rw binds. The walk runs before the rw loop's mkdirs, so a
  // profile dir created for a first login is never masked. ---

  // (a) claude: .claude holds only keep.txt — settings.json, settings.local.json
  // and hooks are all missing, so .claude itself is masked once.
  const homeA = path.join(base, "homeA");
  put(path.join(homeA, ".claude", "keep.txt"));
  const claudeA = sandboxArgs({ agent: "claude", dir: proj, tmp, env: { ...env, HOME: homeA } });
  const claudeADir = path.join(homeA, ".claude");
  const maskA = tmpfsIndex(claudeA, claudeADir);
  assert.ok(maskA > rwIndex(claudeA, claudeADir), "the .claude tmpfs mask comes after its rw bind");
  assert.equal(claudeA[maskA + 2], "--bind", "the mask is followed by child binds");
  assert.equal(claudeA[maskA + 3], path.join(claudeADir, "keep.txt"));
  assert.equal(claudeA[maskA + 4], path.join(claudeADir, "keep.txt"));
  assert.ok(!roTargets(claudeA).some((p) => p.startsWith(claudeADir)), "missing claude ro paths are masked, not ro-bound");

  // (b) devin: two missing ro paths mask two rw dirs; masks go out shortest
  // path first, so .config/devin's tmpfs precedes .local/share/devin's.
  const homeB = path.join(base, "homeB");
  put(path.join(homeB, ".config", "devin", "notes.txt"));
  put(path.join(homeB, ".local", "share", "devin", "login.txt"));
  const devinB = sandboxArgs({ agent: "devin", dir: proj, tmp, env: { ...env, HOME: homeB } });
  const mCfg = path.join(homeB, ".config", "devin"), mShare = path.join(homeB, ".local", "share", "devin");
  const iCfg = tmpfsIndex(devinB, mCfg), iShare = tmpfsIndex(devinB, mShare);
  assert.ok(iCfg > 0 && iShare > 0, "both missing devin ro paths produce tmpfs masks");
  assert.ok(iCfg < iShare, "the shorter mask's tmpfs comes before the deeper mask's");
  for (const [d, f] of [[mCfg, "notes.txt"], [mShare, "login.txt"]]) {
    const t = tmpfsIndex(devinB, d);
    assert.equal(devinB[t + 2], "--bind");
    assert.equal(devinB[t + 3], path.join(d, f));
    assert.equal(devinB[t + 4], path.join(d, f));
  }

  // (c) devin: .config exists but .config/devin does not, and nothing under
  // .local exists — the ro paths' existing ancestors aren't inside any rw
  // bind, so no mask tmpfs is emitted (only the stock home/.cache tmpfs).
  const homeC = path.join(base, "homeC");
  put(path.join(homeC, ".config", "README"));
  const devinC = sandboxArgs({ agent: "devin", dir: proj, tmp, env: { ...env, HOME: homeC } });
  const homeCTmpfs = tmpfsPaths(devinC).filter((p) => p === homeC || p.startsWith(homeC + path.sep));
  assert.deepEqual(homeCTmpfs.sort(), [homeC, path.join(homeC, ".cache")].sort(), "no tmpfs mask when no existing ancestor sits in a writable bind");

  // (d) claude first login: .claude did not exist before the call; the rw loop
  // creates it and binds it writable — it must NOT be masked.
  const homeD = path.join(base, "homeD");
  fs.mkdirSync(homeD, { recursive: true });
  const claudeD = sandboxArgs({ agent: "claude", dir: proj, tmp, env: { ...env, HOME: homeD } });
  const claudeDDir = path.join(homeD, ".claude");
  assert.ok(fs.statSync(claudeDDir).isDirectory(), "the rw loop created .claude for a first login");
  assert.ok(pairs(claudeD).some((b) => b.flag === "--bind" && b.path === claudeDDir), ".claude is bound writable");
  assert.equal(tmpfsIndex(claudeD, claudeDDir), -1, "a profile dir created by sandboxArgs is not masked");
  assert.ok(!tmpfsPaths(claudeD).some((p) => p.startsWith(claudeDDir + path.sep)), "nothing under the new .claude is masked either");
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
console.log("constance-sandbox.robind: tests passed");
