// constance-ctx.mjs sweepOrphanJobTmps: orphaned constance-job-* tmp folders
// (they can hold a keyring login file) go once no live job references them;
// live jobs' folders, symlinks and fresh folders stay. The store resolves
// under XDG_STATE_HOME at import time, so the fake HOME/state are set BEFORE
// the dynamic import — nothing here may touch the real home.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  try { root = fs.mkdtempSync(path.join(base, "constance-sweep-")); break; } catch {}
}
assert.ok(root, "scratch root");
const fakeHome = path.join(root, "home"), state = path.join(root, "state");
fs.mkdirSync(fakeHome, { recursive: true }); fs.mkdirSync(state, { recursive: true });
process.env.HOME = fakeHome; process.env.XDG_STATE_HOME = state;
delete process.env.CONSTANCE_INSTANCE;

const { store, sweepOrphanJobTmps } = await import("./constance-ctx.mjs");

// A scratch tmpDir standing in for os.tmpdir().
const tmpDir = path.join(root, "tmpdir"); fs.mkdirSync(tmpDir, { recursive: true });
const jobDir = (name) => { const p = path.join(tmpDir, name); fs.mkdirSync(p, { recursive: true }); return p; };
const age = (p) => { const t = new Date(Date.now() - 10 * 60e3); fs.utimesSync(p, t, t); };

// Orphan: no job references it -> removed (aged past minAgeMs).
const orphan = jobDir("constance-job-900-deadbeef"); fs.writeFileSync(path.join(orphan, "login"), "x"); age(orphan);
// Live job's tmp (running) -> kept even though it is old.
const liveTmp = jobDir("constance-job-1-aaaaaa"); age(liveTmp);
// A finished job's tmp -> gone: dropJobTmp already had its chance.
const doneTmp = jobDir("constance-job-2-bbbbbb"); age(doneTmp);
// A fresh orphan inside the mkdtemp->jobs.json window -> kept by minAgeMs.
const fresh = jobDir("constance-job-3-cccccc");
// A symlink named like a job tmp -> untouched, never followed.
const symlink = path.join(tmpDir, "constance-job-4-dddddd");
const symlinkTarget = jobDir("real-target"); fs.symlinkSync(symlinkTarget, symlink);
// Non-matching entries -> ignored.
jobDir("unrelated-folder"); fs.writeFileSync(path.join(tmpDir, "constance-job-not-a-dir"), "x");

store.update((s) => {
  s.jobs.push(
    { id: 1, agent: "devin", status: "running", tmp: liveTmp },
    { id: 2, agent: "grok", status: "finished", tmp: doneTmp },
    { id: 5, agent: "codex", status: "waiting", tmpDir: path.join(tmpDir, "constance-job-5-eeeeee") },
  );
});
const tmpDirField = path.join(tmpDir, "constance-job-5-eeeeee"); fs.mkdirSync(tmpDirField); age(tmpDirField);

// A sibling instance's live job (instance B's jobs.json next to this store's)
// shares tmpDir: its tmp must survive this store's sweep too.
const sibDir = `${store.dir}-b`, sibTmp = jobDir("constance-job-6-ffffff"); age(sibTmp);
fs.mkdirSync(sibDir, { recursive: true });
fs.writeFileSync(path.join(sibDir, "jobs.json"), JSON.stringify({ jobs: [{ id: 6, agent: "devin", status: "running", tmp: sibTmp }] }));

const removed = sweepOrphanJobTmps(store, { tmpDir });
assert.deepEqual(removed.sort(), [orphan, doneTmp].sort(), "only true orphans removed");
assert.equal(fs.existsSync(orphan), false, "orphan gone");
assert.equal(fs.existsSync(doneTmp), false, "finished job's tmp gone");
for (const [p, what] of [[liveTmp, "live job tmp"], [tmpDirField, "tmpDir-field job tmp"],
    [sibTmp, "sibling instance job tmp"], [fresh, "fresh orphan inside minAgeMs"],
    [symlink, "symlink"], [symlinkTarget, "symlink target"],
    [path.join(tmpDir, "unrelated-folder"), "unrelated folder"],
    [path.join(tmpDir, "constance-job-not-a-dir"), "non-directory"]])
  assert.ok(fs.existsSync(p), `${what} kept`);
assert.ok(fs.lstatSync(symlink).isSymbolicLink(), "symlink itself untouched");

// Missing tmpDir and a fake store without .dir don't throw.
assert.deepEqual(sweepOrphanJobTmps(store, { tmpDir: path.join(root, "nope") }), []);
const emptyTmp = path.join(root, "emptytmp"); fs.mkdirSync(emptyTmp);
assert.deepEqual(sweepOrphanJobTmps({ read: () => ({ jobs: [] }) }, { tmpDir: emptyTmp }), [], "fake store sweeps with no live refs");

fs.rmSync(root, { recursive: true, force: true });
console.log("constance-ctx.sweep.test.mjs: ok");
