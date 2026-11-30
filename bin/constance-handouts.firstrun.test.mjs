// Goal item 14: on a new machine no real job launches before the owner confirmed
// the first-run card (constanceFirstRunDone). handOut refuses with the card's
// "First run" line; a confirmed card or practice mode is never refused for it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// Same fallback chain as bin/e2e-panel-data.test.mjs: /var/tmp first, then
// ~/.cache (skipped when it resolves under /tmp), then an ignored .cthome.*
// folder in the project checkout — the one writable place inside Constance's
// own worker sandboxes, where /var/tmp is read-only (EROFS).
const tmpIsTmp = (p) => p === "/tmp" || p.startsWith("/tmp/");
const cacheBase = path.join(os.homedir(), ".cache");
const checkout = path.dirname(new URL(".", import.meta.url).pathname);
const bases = [
  { dir: "/var/tmp", prefix: "constance-firstrun-gate-" },
  { dir: cacheBase, prefix: "constance-firstrun-gate-" },
  { dir: checkout, prefix: ".cthome.firstrun-" },
];
let home = "";
for (const b of bases) {
  if (tmpIsTmp(b.dir) || !path.isAbsolute(b.dir)) continue;
  try { fs.mkdirSync(b.dir, { recursive: true }); } catch { continue; }
  try {
    const cand = fs.mkdtempSync(path.join(b.dir, b.prefix));
    if (tmpIsTmp(cand)) { fs.rmSync(cand, { recursive: true, force: true }); continue; }
    home = cand; break;
  } catch {}
}
if (!home) home = fs.mkdtempSync(path.join(os.tmpdir(), "constance-firstrun-gate-"));
process.env.TMPDIR = home;
process.on("exit", () => { try { fs.rmSync(home, { recursive: true, force: true }); } catch {} });
process.env.HOME = home;
process.env.XDG_STATE_HOME = path.join(home, "state");
process.env.XDG_CONFIG_HOME = path.join(home, "config");
const tabs = path.join(home, "state", "omarchy", "agent-usage-tabs");
const cdir = path.join(tabs, "constance");
fs.mkdirSync(cdir, { recursive: true });
const repo = path.join(home, "repo"); fs.mkdirSync(repo);
const goal = { id: "g1", dir: repo, text: "t", status: "running", startedAt: new Date().toISOString() };
fs.writeFileSync(path.join(cdir, "jobs.json"), JSON.stringify({ goal, jobs: [], nextId: 1 }));
// No agent data at all: past the gate, handOut stops at "is not available".
fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));
const settings = (s) => fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify(s));
const { handOut } = await import("./constance-handouts.mjs");
const { store } = await import("./constance-ctx.mjs");
const tryOut = () => { try { handOut({ agent: "devin", task: "x", files: ["a.txt"] }); return ""; } catch (e) { return String(e.message); } };

settings({ constancePractice: false });
assert.match(tryOut(), /^First run: confirm brain, plan and sandbox/, "unconfirmed card refuses a real job");
assert.equal(store.read().jobs.length, 0, "no job was created");
settings({});
assert.match(tryOut(), /^First run/, "a missing practice setting is a real run (practice is off by default)");
settings({ constancePractice: false, constanceFirstRunDone: true });
assert.doesNotMatch(tryOut(), /First run/, "a confirmed card passes the gate");
settings({ constancePractice: true });
assert.doesNotMatch(tryOut(), /First run/, "practice launches nothing, so it is never gated");
fs.rmSync(home, { recursive: true, force: true });
console.log("constance-handouts.firstrun: ok");
