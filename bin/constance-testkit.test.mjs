// constance-testkit.test.mjs — the world factory itself. makeWorld must build
// its whole scratch tree under one mktemp root, never touch the real home, and
// leave nothing behind once the test removes the root. No driver is launched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeWorld } from "./constance-testkit.mjs";
import { insidePluginsDir } from "./scratch-root.mjs";

const PREFIX = "constance-testkit-test-";
const realHome = os.homedir();
// Captured before makeWorld: it sets process.env.TMPDIR to the world root,
// which would otherwise make os.tmpdir() report the world itself.
const scratchBases = ["/var/tmp", "/run", path.join(realHome, ".cache"), os.tmpdir()];
const checkout = path.resolve(new URL("..", import.meta.url).pathname);
const isUnder = (p, base) => { const rel = path.relative(base, p); return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)); };
const tmpIsTmp = (p) => p === "/tmp" || p.startsWith("/tmp/");

const w = makeWorld(PREFIX);
try {
  assert.ok(path.isAbsolute(w.root), "root is absolute");
  // Two acceptable shapes: the classic scratch bases with the caller's
  // prefix, or — when every base is unusable (e.g. HOME under /tmp inside a
  // worker sandbox) — a dir directly in the project checkout whose basename
  // carries the kit's own `.cthome.testkit-` prefix (gitignored).
  const inOldBase = scratchBases.some((b) => isUnder(w.root, b)) && path.basename(w.root).startsWith(PREFIX);
  const inCheckout = path.dirname(w.root) === checkout && path.basename(w.root).startsWith(".cthome.testkit-");
  assert.ok(inOldBase || inCheckout, `root keeps a known prefix under a scratch base or the checkout: ${w.root}`);
  assert.ok(!tmpIsTmp(w.root), `root is never under /tmp: ${w.root}`);
  assert.ok(!insidePluginsDir(w.root), `root is never inside an Omarchy plugins folder: ${w.root}`);
  assert.equal(process.env.TMPDIR, w.root, "TMPDIR points at the world root");

  // Every promised dir exists, all inside root. `worktrees` is a path the kit
  // hands out (CONSTANCE_WORKTREES); constance-worktree.mjs mkdirs it lazily.
  for (const d of ["state", "bin", "repo", "home", "proc"]) {
    assert.ok(fs.statSync(path.join(w.root, d)).isDirectory(), `${d} exists`);
  }
  assert.equal(w.state, path.join(w.root, "state"));
  assert.equal(w.bin, path.join(w.root, "bin"));
  assert.equal(w.repo, path.join(w.root, "repo"));
  assert.equal(w.fakeHome, path.join(w.root, "home"));
  assert.equal(w.worktrees, path.join(w.root, "worktrees"));
  assert.equal(w.proc, path.join(w.root, "proc"));

  // The fake home is never the real one and lives inside the scratch root.
  assert.notEqual(w.fakeHome, realHome);
  assert.notEqual(w.env.HOME, realHome);
  assert.ok(isUnder(w.env.HOME, w.root), "env HOME stays inside the world");
  assert.equal(w.env.HOME, w.fakeHome);
  assert.equal(w.env.XDG_STATE_HOME, w.state);
  assert.ok(isUnder(w.env.XDG_STATE_HOME, w.root), "XDG_STATE_HOME stays inside the world");
  assert.equal(w.env.SQUAD_PROJECTS, path.join(w.fakeHome, "Projects"));
  assert.ok(fs.statSync(w.env.SQUAD_PROJECTS).isDirectory(), "fake Projects dir exists");
  assert.ok(isUnder(w.env.PATH.split(":")[0], w.bin), "fake bin leads PATH");
  assert.equal(w.env.CONSTANCE_PROC, w.proc);

  // The state tree carries data.json and settings.json (practice off).
  const data = JSON.parse(fs.readFileSync(path.join(w.tabs, "data.json"), "utf8"));
  assert.ok(Array.isArray(data.agents) && data.agents.length >= 3, "writeData seeded agents");
  const settings = JSON.parse(fs.readFileSync(path.join(w.tabs, "settings.json"), "utf8"));
  assert.equal(settings.constancePractice, false);

  // Fake bin scripts exist and are executable; the agent stubs embed the
  // scratch root so they only ever touch this world. busctl is a plain
  // `sleep 30` quiet stub by design (never touches the real session bus).
  for (const name of ["claude", "grok", "devin", "busctl", "notify-send"]) {
    const p = path.join(w.bin, name);
    assert.ok(fs.statSync(p).mode & 0o111, `${name} is executable`);
  }
  for (const name of ["claude", "grok", "devin", "notify-send"]) {
    assert.ok(fs.readFileSync(path.join(w.bin, name), "utf8").includes(w.root), `${name} is bound to this world`);
  }
  assert.match(fs.readFileSync(path.join(w.bin, "busctl"), "utf8"), /sleep 30/, "busctl stays a quiet stub");
  assert.ok(fs.existsSync(path.join(w.fakeHome, "home-marker")), "fake home marker exists");
  assert.ok(fs.existsSync(path.join(w.proc, "loadavg")) && fs.existsSync(path.join(w.proc, "meminfo")), "fake proc files exist");

  // The repo is a real git repo with one commit; helpers work.
  assert.equal(w.git("rev-list", "--count", "HEAD").trim(), "1");
  assert.equal(fs.readFileSync(path.join(w.repo, "a.txt"), "utf8"), "a\n");
  w.writeData(0.5, 0.2);
  const d2 = JSON.parse(fs.readFileSync(path.join(w.tabs, "data.json"), "utf8"));
  assert.equal(d2.agents[0].limits[0].percent, 0.5, "writeData rewrites the meters");
  assert.ok(w.soon(1) > new Date().toISOString(), "soon() is in the future");

  // Cleanup removes everything the world made.
  const entries = fs.readdirSync(w.root);
  assert.ok(entries.length > 0, "world populated before cleanup");
  fs.rmSync(w.root, { recursive: true, force: true });
  assert.ok(!fs.existsSync(w.root), "root is gone after cleanup");
  // The parent scratch dir itself is untouched (only our mkdtemp dir went).
  assert.ok(fs.existsSync(path.dirname(w.root)), "scratch base still exists");
} finally {
  try { fs.rmSync(w.root, { recursive: true, force: true }); } catch {}
}

// A second world gets its own root — worlds never share scratch.
const w2 = makeWorld(PREFIX);
try {
  assert.notEqual(w2.root, w.root, "each call makes a fresh root");
  assert.notEqual(w2.fakeHome, w.fakeHome);
  assert.equal(process.env.TMPDIR, w2.root, "TMPDIR follows the newest world");
} finally {
  fs.rmSync(w2.root, { recursive: true, force: true });
}
console.log("constance-testkit: tests passed");
