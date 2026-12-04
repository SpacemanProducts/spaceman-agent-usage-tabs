// constance-phone.alert.test.mjs — the phone page's top banner. Drives the REAL
// `constance-phone.mjs serve` child process in a fake HOME/XDG world (scratch
// dirs via makeScratchDir, never the real home): /api/status must carry an
// `attention` object — the last goal's needsOwner reason and the count of
// queued goals still waiting for laptop approval — and the page must render it
// in a banner above the status block, read-only (no approve route anywhere).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeScratchDir } from "./scratch-root.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "constance-phone.mjs");

const root = makeScratchDir("constance-phone-alert-");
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

const jobsFile = path.join(stateDir, "jobs.json");
const queueFile = path.join(stateDir, "goal-queue.json");
const writeJobs = (goal, jobs = []) =>
  fs.writeFileSync(jobsFile, JSON.stringify({ goal, jobs, next: 2, guards: {} }) + "\n");
const writeQueue = (goals) =>
  fs.writeFileSync(queueFile, JSON.stringify({ goals, paused: "", ownerPaused: false, ownerPausedAt: 0 }) + "\n");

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
const status = async (token) => {
  const st = await req({ path: "/api/status", token });
  assert.equal(st.status, 200, "status answers 200");
  return st.json;
};

try {
  const deadline = Date.now() + 60e3;
  while (!out.includes("phone control on") && Date.now() < deadline && child.exitCode === null) await sleep(50);
  const bound = /phone control on 127\.0\.0\.1:(\d+)/.exec(out);
  assert.ok(bound, `server did not start: ${out}\n${err}`);
  port = Number(bound[1]);
  const token = fs.readFileSync(path.join(stateDir, "phone-token"), "utf8").trim();

  // --- a goal that ended needing the owner ---
  writeJobs({ id: "g1", text: `fix the build in ${proj}`, status: "failed", needsOwner: "Two branches diverged — pick one to keep" });
  writeQueue([]);
  {
    const st = await status(token);
    assert.ok(st.attention, "status carries an attention object");
    assert.equal(st.attention.waitingApproval, 0, "no queued approvals");
    assert.match(st.attention.needsOwner, /Two branches diverged/, "the goal's needsOwner reason reaches attention");
    assert.equal(st.goal.status, "failed", "goal.status is passed through");
    assert.equal(st.goal.needsOwner, "Two branches diverged — pick one to keep");
  }

  // --- a queued goal still waiting for laptop approval ---
  writeJobs({ id: "g2", text: "ordinary running work", status: "running" });
  writeQueue([
    { id: "q-one", text: "phone goal one", dir: proj, addedAt: 1, needsApproval: true },
    { id: "q-two", text: "plain queued goal", dir: proj, addedAt: 2 },
  ]);
  {
    const st = await status(token);
    assert.equal(st.attention.needsOwner, "", "a running goal with no needsOwner shows nothing");
    assert.equal(st.attention.waitingApproval, 1, "only the needsApproval goal counts");
  }

  // --- an ordinary running goal, nothing waiting ---
  writeJobs({ id: "g3", text: "ordinary running work", status: "running" });
  writeQueue([{ id: "q-three", text: "plain queued goal", dir: proj, addedAt: 3 }]);
  {
    const st = await status(token);
    assert.equal(st.attention.needsOwner, "", "ordinary goal: no owner attention");
    assert.equal(st.attention.waitingApproval, 0, "ordinary goal: no approval wait");
  }

  // --- no path or email leaks through attention ---
  writeJobs({ id: "g4", text: `work in ${proj}`, status: "done", needsOwner: `see ${proj}/notes.txt or mail owner@example.com` });
  writeQueue([]);
  {
    const raw = await req({ path: "/api/status", token });
    assert.equal(raw.status, 200);
    assert.equal(raw.text.includes(home), false, "no home path leaks into the status payload");
    assert.equal(raw.text.includes("owner@example.com"), false, "no email leaks into the status payload");
    const st = raw.json;
    assert.ok(st.attention.needsOwner.length > 0, "the scrubbed reason still says something");
  }

  // --- the page: banner above #status, renderAlert, no approve route ---
  const page = await req({ path: "/" });
  assert.equal(page.status, 200, "the bootstrap page loads");
  assert.ok(page.text.includes('id="alert"'), "the page has the alert banner element");
  assert.ok(page.text.indexOf('id="alert"') < page.text.indexOf('id="status"'), "the banner sits above the status block");
  assert.ok(page.text.includes("renderAlert"), "the page defines renderAlert");
  assert.ok(page.text.includes("renderAlert(s)"), "refresh() calls renderAlert");
  assert.ok(!page.text.includes("/api/approve"), "the page has no approve route");
  const urls = [...new Set([...page.text.matchAll(/"(\/api\/[^"]+)"/g)].map((x) => x[1]))].sort();
  assert.deepEqual(urls, ["/api/goal", "/api/pause", "/api/resume", "/api/status"], "the page calls only the four read/write routes it had");
} finally {
  child.kill("SIGTERM");
  await Promise.race([new Promise((r) => child.once("exit", r)), sleep(5000)]);
  if (child.exitCode === null) child.kill("SIGKILL");
  fs.rmSync(root, { recursive: true, force: true });
}

console.log("constance-phone.alert.test.mjs ok");
