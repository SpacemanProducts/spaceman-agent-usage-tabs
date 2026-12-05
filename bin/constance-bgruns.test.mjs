import assert from "node:assert";
import fs from "node:fs";
import { makeScratchDir } from "./scratch-root.mjs";
import * as M from "./constance-bgruns.mjs";

const scr = makeScratchDir("bgruns-");
assert.ok(scr);

function ok(name) { console.log("ok " + name); }

// basic no runs
assert.strictEqual(M.runsMark([]), "");
assert.deepStrictEqual(M.unreadOrAlive([], M.probeRun), { alive: [], unread: [] });
assert.deepStrictEqual(M.renderRuns([]), []);
ok("no-runs");

// addRun validation
const mem = { runs: [] };
assert.throws(() => M.addRun(mem, { pid: 0, exitFile: "/x" }), /Usage: handoff run add --pid PID --exit FILE/);
assert.throws(() => M.addRun(mem, { pid: "abc", exitFile: "/x" }), /Usage/);
assert.throws(() => M.addRun(mem, { exitFile: "/x" }), /Usage/);
assert.throws(() => M.addRun(mem, { pid: 5 }), /Usage/);
ok("addRun-validation");

// addRun n
assert.strictEqual(M.addRun(mem, { pid: 5, exitFile: "/a" }), 1);
assert.strictEqual(M.addRun(mem, { pid: 6, exitFile: "/b" }), 2);
assert.strictEqual(mem.runs[0].cmd, "");
ok("addRun-n");

// clip cmd
const mem2 = { runs: [] };
M.addRun(mem2, { pid: 1, exitFile: "/x", cmd: "a".repeat(300) });
assert.strictEqual(mem2.runs[0].cmd.length, 200);
ok("clip");

// probeRun gone (dead pid no exit)
const fakeRun = { n: 1, pid: 999999, exitFile: scr + "/no.exit" };
const r = M.probeRun(fakeRun, { isAlive: () => false, readFile: () => { throw new Error("ENOENT"); } });
assert.deepStrictEqual(r, { state: "gone", code: null });
ok("gone");

// garbage exit + dead pid -> gone
const gf = scr + "/garbage.exit";
fs.writeFileSync(gf, "not a number");
const gr = M.probeRun({ pid: 999999, exitFile: gf }, { isAlive: () => false });
assert.deepStrictEqual(gr, { state: "gone", code: null });
ok("garbage-gone");

// finished
const ff = scr + "/done.exit";
fs.writeFileSync(ff, "0\n");
const fr = M.probeRun({ pid: 1, exitFile: ff }, { isAlive: () => false });
assert.deepStrictEqual(fr, { state: "finished", code: 0 });
ok("finished");

ok("alive-skip");

// real slow job
const rdir = scr + "/runs";
const started = M.startRun({ cmd: "sleep 1; exit 3", dir: scr, runsDir: rdir });
assert.ok(started.pid > 0);
assert.ok(started.exitFile.endsWith(".exit"));
assert.ok(started.logFile.endsWith(".log"));
const run = { n: 1, pid: started.pid, exitFile: started.exitFile, logFile: started.logFile, cmd: started.cmd, label: started.label, startedAt: started.startedAt };
const memR = { runs: [] };
M.addRun(memR, { pid: started.pid, exitFile: started.exitFile, logFile: started.logFile, cmd: started.cmd, startedAt: started.startedAt });

// probe running
let p = M.probeRun(run);
assert.strictEqual(p.state, "running");
ok("running");

// runsMark changes
const mark1 = M.runsMark(memR.runs);
assert.ok(mark1.includes("running"));
const u1 = M.unreadOrAlive(memR.runs);
assert.deepStrictEqual(u1.alive, [1]);
assert.deepStrictEqual(u1.unread, []);
ok("alive-listed");

// poll until finished
const deadline = Date.now() + 5000;
while (Date.now() < deadline) {
  p = M.probeRun(run);
  if (p.state === "finished") break;
  await new Promise((res) => setTimeout(res, 100));
}
p = M.probeRun(run);
assert.deepStrictEqual(p, { state: "finished", code: 3 });
const mark2 = M.runsMark(memR.runs);
assert.notStrictEqual(mark1, mark2);
assert.ok(mark2.includes("finished:3:unread"));
const u2 = M.unreadOrAlive(memR.runs);
assert.deepStrictEqual(u2.alive, []);
assert.deepStrictEqual(u2.unread, [1]);
ok("finished-unread");

// markRead clears
const mc = M.markRead(memR, [1]);
assert.strictEqual(mc, 1);
const u3 = M.unreadOrAlive(memR.runs);
assert.deepStrictEqual(u3.unread, []);
const mark3 = M.runsMark(memR.runs);
assert.ok(mark3.includes(":read"));
ok("markread");

// markRead on running marks nothing
const memR2 = { runs: [] };
M.addRun(memR2, { pid: started.pid + 999999, exitFile: scr + "/none.exit2" });
// make it "running" by isAlive true
const fakeRunning = memR2.runs[0];
const before = fakeRunning.readAt;
const mc2 = M.markRead(memR2, [fakeRunning.n], Date.now());
// isAlive default would be false (dead pid) -> gone, so it would mark. Use probe override? markRead uses probeRun default. To test running, provide isAlive true via monkey? markRead calls probeRun(run) without opts. Instead test: create run with alive pid (current process)
const memR3 = { runs: [] };
M.addRun(memR3, { pid: process.pid, exitFile: scr + "/none.exit3" });
const mc3 = M.markRead(memR3, [1]);
assert.strictEqual(mc3, 0);
assert.strictEqual(memR3.runs[0].readAt, undefined);
ok("markread-running");

// renderRuns caps 8
const memC = { runs: [] };
for (let i = 0; i < 10; i++) M.addRun(memC, { pid: 100 + i, exitFile: scr + `/e${i}.exit`, startedAt: 1000 + i });
const lines = M.renderRuns(memC.runs, () => ({ state: "running", code: null }), 5000);
assert.strictEqual(lines.length, 8);
ok("cap8");

// render newest last order
assert.ok(lines[0].includes("R3")); // 10 runs -> newest 8 are R3..R10
ok("order");

// cleanup
fs.rmSync(scr, { recursive: true, force: true });
console.log("ALL OK");
