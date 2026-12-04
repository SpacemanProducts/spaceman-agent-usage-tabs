// constance-phone.queue.test.mjs — the phone page shows the goal queue
// read-only. Drives the REAL `constance-phone.mjs serve` child process in a
// fake HOME/XDG world (scratch dirs via makeScratchDir, never the real home):
// two queued goals in different states must appear in /api/status AND in the
// page's rendered list, and no POST/PUT — approve-shaped bodies and paths
// included — may approve, reorder or start one.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import vm from "node:vm";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeScratchDir } from "./scratch-root.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "constance-phone.mjs");

const root = makeScratchDir("constance-phone-queue-");
assert.ok(root, "no scratch dir available");
const home = path.join(root, "home");
const xdg = path.join(root, "xdg");
const config = path.join(root, "config");
const proj = path.join(home, "proj");
const stateBase = path.join(xdg, "omarchy", "agent-usage-tabs");
const stateDir = path.join(stateBase, "constance");
for (const d of [home, xdg, config, proj, stateDir]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(stateBase, "settings.json"), JSON.stringify({ constancePhone: true }));
// A fresh data.json keeps freshData() from spawning the collector mid-test.
fs.writeFileSync(path.join(stateBase, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));
// Two queued goals in different states: q-one still needs the owner's laptop
// approval (needsApproval, as a phone-added goal), q-two is an ordinary
// pending goal.
fs.writeFileSync(path.join(stateDir, "goal-queue.json"), JSON.stringify({
  goals: [
    { id: "q-one", text: "first queued goal", dir: proj, addedAt: 1, needsApproval: true },
    { id: "q-two", text: "second queued goal", dir: proj, addedAt: 2 },
  ],
  paused: "", ownerPaused: false, ownerPausedAt: 0,
}) + "\n");
// A goal already running: `goals resume` (the /api/resume route's real work)
// only starts the next queued goal when nothing is running — this keeps the
// approve-sweep below from taking q-two off the queue as a side effect.
fs.writeFileSync(path.join(stateDir, "jobs.json"), JSON.stringify({
  goal: { id: "current", text: "work in progress", status: "running" },
  jobs: [], next: 2, guards: {},
}) + "\n");

// A free port for the real server (CONSTANCE_PHONE_PORT), so parallel test
// runs never collide on the default 8765.
let port = await new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
});

const env = { ...process.env, HOME: home, XDG_STATE_HOME: xdg, XDG_CONFIG_HOME: config, CONSTANCE_PHONE_PORT: String(port) };
for (const k of Object.keys(env)) if (k.startsWith("CONSTANCE_") && k !== "CONSTANCE_PHONE_PORT") delete env[k];

const child = spawn(process.execPath, [CLI, "serve"], { env });
let out = "", err = "";
child.stdout.on("data", (c) => { out += c; });
child.stderr.on("data", (c) => { err += c; });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function req({ method = "GET", path: p = "/", token, body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (token !== undefined) headers["Authorization"] = "Bearer " + token;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const r = http.request({ host: "127.0.0.1", port, method, path: p, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json;
        try { json = JSON.parse(text); } catch { json = undefined; }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    r.on("error", reject);
    if (body !== undefined) r.write(JSON.stringify(body));
    r.end();
  });
}

try {
  const deadline = Date.now() + 60e3;
  while (!out.includes("phone control on") && Date.now() < deadline && child.exitCode === null) await sleep(50);
  const bound = /phone control on 127\.0\.0\.1:(\d+)/.exec(out);
  assert.ok(bound, `server did not start: ${out}\n${err}`);
  port = Number(bound[1]);
  const token = fs.readFileSync(path.join(stateDir, "phone-token"), "utf8").trim();

  // --- /api/status carries the queue, both states ---
  const st = await req({ path: "/api/status", token });
  assert.equal(st.status, 200, "status answers 200");
  const goals = st.json.queue && st.json.queue.goals;
  assert.ok(Array.isArray(goals) && goals.length === 2, "status carries the two queued goals");
  assert.equal(goals[0].text, "first queued goal");
  assert.equal(goals[0].state, "waiting-owner", "needsApproval shows as waiting-owner");
  assert.equal(goals[1].text, "second queued goal");
  assert.equal(goals[1].state, "pending", "a plain queued goal is pending");
  assert.equal(st.text.includes(home), false, "no home path leaks into the status payload");

  // --- the page renders both states, read-only ---
  const page = await req({ path: "/" });
  assert.equal(page.status, 200, "the bootstrap page loads");
  // The page's only API calls are the four it already had — no approve route.
  const urls = [...new Set([...page.text.matchAll(/"(\/api\/[^"]+)"/g)].map((x) => x[1]))].sort();
  assert.deepEqual(urls, ["/api/goal", "/api/pause", "/api/resume", "/api/status"], "the page calls no approve or queue-write route");
  const script = /<script>([\s\S]*?)<\/script>/.exec(page.text);
  assert.ok(script, "the page has its script");
  // Run the page's real script in a stub DOM: localStorage holds a token so it
  // fetches /api/status (stubbed to the response above) and renders the queue.
  const elements = new Map();
  let liN = 0;
  const makeEl = (id) => ({ id, hidden: false, textContent: "", value: "", innerHTML: "", children: [], appendChild(c) { this.children.push(c); } });
  const sandbox = {
    document: {
      getElementById: (id) => { if (!elements.has(id)) elements.set(id, makeEl(id)); return elements.get(id); },
      createElement: () => makeEl("li-" + (++liN)),
    },
    localStorage: { getItem: (k) => (k === "constance-phone-token" ? "tok" : null), setItem() {} },
    fetch: (url) => {
      assert.equal(url, "/api/status", "the page only fetches status");
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(st.json) });
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(script[1], sandbox);
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  const queueEl = elements.get("queue");
  assert.ok(queueEl, "the page has a queue list element");
  assert.equal(queueEl.children.length, 2, "the page rendered both queued goals");
  assert.match(queueEl.children[0].textContent, /first queued goal/);
  assert.match(queueEl.children[0].textContent, /waiting-owner/);
  assert.match(queueEl.children[1].textContent, /second queued goal/);
  assert.match(queueEl.children[1].textContent, /pending/);

  // --- no POST/PUT can approve, reorder or start a queued goal ---
  // Every route x POST/PUT x approve-shaped bodies. Approve paths and all PUTs
  // must be refused outright; the two real queue writes (pause/resume) ignore
  // unknown fields and still cannot approve — checked on the file below.
  const routes = ["/api/status", "/api/goal", "/api/pause", "/api/resume", "/api/approve", "/api/queue/approve", "/approve", "/queue/approve"];
  const bodies = [{ approve: true }, { approve: true, id: "q-one" }, { id: "q-one", approve: true }];
  for (const p of routes) {
    for (const method of ["POST", "PUT"]) {
      for (const body of bodies) {
        const r = await req({ method, path: p, token, body });
        if (p.includes("approve") || method === "PUT" || p === "/api/status" || p === "/api/goal") {
          assert.ok(r.status >= 400, `${method} ${p} ${JSON.stringify(body)} must be refused, got ${r.status}`);
        }
      }
    }
  }
  const q = JSON.parse(fs.readFileSync(path.join(stateDir, "goal-queue.json"), "utf8"));
  assert.deepEqual(q.goals.map((g) => g.id), ["q-one", "q-two"], "no goal was added, removed or reordered");
  assert.equal(q.goals[0].needsApproval, true, "the phone could not approve the goal");
  assert.equal(q.goals[0].text, "first queued goal");
  assert.equal(q.goals[1].text, "second queued goal");
} finally {
  child.kill("SIGTERM");
  await Promise.race([new Promise((r) => child.once("exit", r)), sleep(5000)]);
  if (child.exitCode === null) child.kill("SIGKILL");
  fs.rmSync(root, { recursive: true, force: true });
}

console.log("constance-phone.queue.test.mjs ok");
