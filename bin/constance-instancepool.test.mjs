// Combined test for the Constance instance layer: bin/constance-instances.mjs
// (shared job-id counter across child processes, per-instance state/branch/
// worktree names, one-live-instance repo claims) and bin/constance-pool.mjs
// (the 10-slot Devin pool shared by instances A, B and C). Everything lives
// in mktemp dirs with a fake HOME; git repos are real
// temporary ones. Run: node bin/constance-instancepool.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { INSTANCES, stateDir, sharedDir, nextJobId, branchFor, worktreeFor, repoKey, claimRepo, releaseRepo } from "./constance-instances.mjs";
import { MAX_COPIES, POOL_FILE } from "./constance-pool.mjs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "constance-instancepool-"));
const fakeHome = path.join(tmpRoot, "home");
fs.mkdirSync(fakeHome);
const realHome = process.env.HOME;
process.env.HOME = fakeHome;

const INST_URL = new URL("./constance-instances.mjs", import.meta.url).href;
const POOL_URL = new URL("./constance-pool.mjs", import.meta.url).href;
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

// Spawn one module child per env in `envs` running `src`; resolves with
// { lines, children } once every child has printed a line (children may
// stay alive holding resources — kill them when done).
function spawnLines(src, envs) {
  const n = envs.length;
  const children = [];
  const lines = [];
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      for (const c of children) c.kill();
      reject(new Error(`children hung after ${lines.length}/${n} lines: ${lines.join(" | ")}`));
    }, 20000);
    for (const extraEnv of envs) {
      const c = spawn(process.execPath, ["--input-type=module", "-e", src], {
        env: { ...process.env, ...extraEnv },
        stdio: ["ignore", "pipe", "inherit"],
      });
      children.push(c);
      c.stdout.on("data", (d) => {
        lines.push(...String(d).trim().split("\n").filter(Boolean));
        if (lines.length >= n) { clearTimeout(timer); resolve({ lines, children }); }
      });
      c.on("error", reject);
    }
  });
}

function gitRepo() {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "repo-"));
  const g = (...args) => {
    const r = spawnSync("git", args, { cwd: dir, env: GIT_ENV, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  g("init", "-b", "main");
  g("commit", "--allow-empty", "-m", "init");
  return { dir, g };
}

try {
  // ---- 3 child processes x 30 job ids on one shared dir: 90 distinct ----
  {
    const base = path.join(tmpRoot, "constance");
    const shared = sharedDir(base);
    const dirs = INSTANCES.map((id) => stateDir(id, base));
    const src = `import { nextJobId } from ${JSON.stringify(INST_URL)};
      const shared = process.env.SHARED, dirs = process.env.DIRS.split(":");
      const ids = [];
      for (let i = 0; i < 30; i++) ids.push(nextJobId(shared, dirs));
      console.log(ids.join(","));`;
    const { lines, children } = await spawnLines(src, [0, 1, 2].map(() => ({
      SHARED: shared,
      DIRS: dirs.join(":"),
    })));
    for (const c of children) c.kill();
    const ids = lines.flatMap((l) => l.split(",").map(Number));
    assert.equal(ids.length, 90, `90 ids allocated, got ${ids.length}`);
    assert.equal(new Set(ids).size, 90, "every job id is distinct across instances");
    assert.equal(Math.min(...ids), 1);
    assert.equal(Math.max(...ids), 90);
    assert.equal(fs.existsSync(`${shared}/job-counter.lock`), false, "counter lock released");
  }

  // ---- seeded counter: A's jobs.json max id 368 -> next is 369 ----
  {
    const base = path.join(tmpRoot, "constance-seeded");
    const dirA = stateDir("A", base);
    fs.mkdirSync(dirA, { recursive: true });
    assert.equal(dirA, base, "A's state dir is the unchanged base dir");
    fs.writeFileSync(path.join(dirA, "jobs.json"),
      JSON.stringify({ goal: null, jobs: [{ id: 1 }, { id: 368 }], next: 369 }));
    const dirs = INSTANCES.map((id) => stateDir(id, base));
    assert.equal(nextJobId(sharedDir(base), dirs), 369, "counter seeds from the max id in jobs.json");
    assert.equal(nextJobId(sharedDir(base), dirs), 370, "then increments");
  }

  // ---- branch and worktree names differ per instance for one job ----
  {
    const env = { CONSTANCE_WORKTREES: path.join(tmpRoot, "wts") };
    const branches = INSTANCES.map((id) => branchFor(id, 42));
    const wts = INSTANCES.map((id) => worktreeFor(id, 42, env));
    assert.equal(new Set(branches).size, 3, "branches differ: " + branches.join(", "));
    assert.equal(new Set(wts).size, 3, "worktrees differ");
    assert.equal(branches[0], "constance/job-42");
    assert.equal(branches[1], "constance-b/job-42");
    assert.equal(branches[2], "constance-c/job-42");
    assert.ok(wts[0].endsWith(path.join("wts", "job-42")), "A keeps the flat worktree path");
    assert.ok(wts[1].endsWith(path.join("wts", "b", "job-42")));
    assert.ok(wts[2].endsWith(path.join("wts", "c", "job-42")));
  }

  // ---- one repo, one live instance: B refused until A releases ----
  {
    const shared = sharedDir(path.join(tmpRoot, "constance-claims"));
    const { dir, g } = gitRepo();
    const a = claimRepo("A", dir, shared);
    assert.throws(() => claimRepo("B", dir, shared), /already claimed by Constance A/);
    assert.throws(() => claimRepo("C", dir, shared), /already claimed/);
    // A linked worktree resolves to the same common git dir: still refused.
    const wt = fs.mkdtempSync(path.join(tmpRoot, "wt-"));
    fs.rmdirSync(wt);
    g("worktree", "add", "-b", "wt-branch", wt);
    assert.equal(repoKey(wt), repoKey(dir), "a worktree shares the repo's common dir");
    assert.throws(() => claimRepo("B", wt, shared), /already claimed/);
    a.release();
    const b = claimRepo("B", dir, shared);
    assert.throws(() => claimRepo("A", dir, shared), /already claimed by Constance B/);
    b.release();
    const c = claimRepo("C", wt, shared);
    c.release();
    // A released repo is claimable again by anyone.
    const again = claimRepo("A", dir, shared);
    again.release();
  }

  // ---- the pool never hands out more than MAX_COPIES slots across A/B/C ----
  {
    const shared = path.join(tmpRoot, "pool-shared");
    fs.mkdirSync(shared, { recursive: true });
    const PER_INSTANCE = 15;
    const src = `import { acquire } from ${JSON.stringify(POOL_URL)};
      const dir = process.env.POOL_DIR, inst = process.env.INST;
      let ok = 0, full = 0;
      for (let i = 0; i < ${PER_INSTANCE}; i++) {
        const r = acquire(dir, { instance: inst, jobId: inst + "-" + i, pid: process.pid });
        if (r.ok) ok++; else full++;
      }
      console.log(inst + " " + ok + " " + full);
      setInterval(() => {}, 1000);`;
    const { lines, children } = await spawnLines(src,
      ["A", "B", "C"].map((inst) => ({ POOL_DIR: shared, INST: inst })));
    for (const c of children) c.kill();
    let okTotal = 0, fullTotal = 0;
    for (const line of lines) {
      const [inst, ok, full] = line.split(/\s+/);
      assert.ok(["A", "B", "C"].includes(inst), `unexpected instance ${inst}`);
      okTotal += Number(ok);
      fullTotal += Number(full);
    }
    assert.equal(okTotal, MAX_COPIES, `pool handed out exactly ${MAX_COPIES} slots, got ${okTotal}`);
    assert.equal(okTotal + fullTotal, 3 * PER_INSTANCE);
    assert.equal(fullTotal, 3 * PER_INSTANCE - MAX_COPIES, "every acquire past the cap was refused");
    const slots = JSON.parse(fs.readFileSync(path.join(shared, POOL_FILE), "utf8")).slots;
    assert.equal(Object.keys(slots).length, MAX_COPIES, "pool file never exceeds the cap");
    const held = new Set(Object.values(slots).map((s) => s.instance));
    assert.ok([...held].every((i) => ["A", "B", "C"].includes(i)), "slots belong to real instances");
  }
} finally {
  process.env.HOME = realHome;
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
console.log("constance-instancepool: ok");
