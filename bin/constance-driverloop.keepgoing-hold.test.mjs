// The "a step would hit the usage pause" hold must not override Keep going or
// the ride to the reset. Fake home, fake limit reading, no real agents.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "constance-keephold-"));
process.env.HOME = home;
delete process.env.XDG_STATE_HOME;
const base = path.join(home, ".local/state/omarchy/agent-usage-tabs");
fs.mkdirSync(path.join(base, "constance"), { recursive: true });
fs.mkdirSync(path.join(home, "proj"));

const reading = (used, keepGoing, resetHours = 3) => {
  const resetsAt = new Date(Date.now() + resetHours * 3600e3).toISOString();
  fs.writeFileSync(path.join(base, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [{ id: "claude", name: "Claude Code", installed: true, signedIn: true, limitsFetchedAt: Date.now(), limits: [{ title: "Session", percent: used, resetsAt }] }] }));
  const f = path.join(base, "constance", "keep-going.json");
  if (keepGoing) fs.writeFileSync(f, JSON.stringify({ title: "Session", resetsAt: Date.parse(resetsAt), at: Date.now() }));
  else fs.rmSync(f, { force: true });
};

reading(0.1, false);
const { store } = await import("./constance-ctx.mjs");
const { decideStep } = await import("./constance-driverloop.mjs");
store.update((s) => {
  s.goal = { id: "g", status: "running", dir: path.join(home, "proj"), text: "do x" };
  s.jobs = [{ id: 1, goal: "g", agent: "devin", status: "finished", finishedAt: Date.now() - 3600e3, files: ["a"], dir: s.goal.dir }];
});

for (const [name, used, kg, hours, want] of [
  ["well under the line", 0.5, false, 3, "review"],
  ["just under the line, no Keep going", 0.88, false, 3, "wait"],
  ["Keep going at 91%", 0.91, true, 3, "review"],
  ["Keep going at 96%", 0.96, true, 3, "review"],
  ["reset close at 88%", 0.88, false, 0.33, "review"],
  ["reset close at 92%", 0.92, false, 0.33, "review"],
]) {
  reading(used, kg, hours);
  assert.equal(decideStep(store.read()).action, want, name);
}
fs.rmSync(home, { recursive: true, force: true });
console.log("ok keep-going hold");
