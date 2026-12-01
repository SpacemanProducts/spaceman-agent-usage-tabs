// Constance's phone control: a tiny HTTP server the owner's phone can reach
// (through Tailscale Serve or an SSH tunnel — never directly) to read her
// status, queue a goal, and pause or resume the goal queue. A goal added here
// carries --source phone, so it waits as needsApproval until the owner runs
// "goals approve ID" on the laptop — it never starts by itself.
//
// Security, in order:
//   - OFF unless settings.json has constancePhone: true (startPhone returns an
//     inert handle and binds nothing otherwise).
//   - Binds ONLY to 127.0.0.1; any other host is refused.
//   - Every request but the bootstrap page needs `Authorization: Bearer <token>`,
//     compared with crypto.timingSafeEqual. The token lives in
//     <state dir>/phone-token, created 0600 from crypto.randomBytes(24) base64url
//     when missing, and is never logged or printed except by the `token` command.
//   - After 5 bad tokens in 60 s from any client, every protected request gets
//     429 for 60 s.
//   - Bodies are capped at 16 KB, JSON only; no CORS; Cache-Control no-store;
//     X-Content-Type-Options nosniff on every response.
//
// The status object the page renders (from deps.status()) is:
//   { goal: { text, items: [{ n, text, state }], done, total, line } | null,
//     jobs: { running, held, finished, other },
//     paused: { owner: boolean, reason: string },
//     pace: the pace() result { mode, reason, windows: [{ title, used, ... }] } }
// deps (all injectable for tests):
//   addGoal({ text, dir }) -> goal, pause() -> void, resume() -> void,
//   status() -> the object above, home (string), lastDir (string | () -> string).
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomBytes, timingSafeEqual } from "node:crypto";

const LOOPBACK = "127.0.0.1";
const MAX_BODY = 16 * 1024;
const BAD_LIMIT = 5;
const BAD_WINDOW_MS = 60_000;
const BLOCK_MS = 60_000;
const GOAL_MIN = 1;
const GOAL_MAX = 4000;

export function tokenFile(stateDir) {
  return path.join(stateDir, "phone-token");
}

// The bearer token, created 0600 on first use. Returns "" only if the state dir
// can't be written, which startPhone treats as a refusal to serve.
export function readToken(stateDir) {
  const file = tokenFile(stateDir);
  try {
    const t = fs.readFileSync(file, "utf8").trim();
    if (t) return t;
  } catch {}
  const t = randomBytes(24).toString("base64url");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(file, t, { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch {}
  return t;
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a ?? ""), "utf8");
  const bb = Buffer.from(String(b ?? ""), "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

const baseHeaders = () => ({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { ...baseHeaders(), "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}
function sendText(res, code, text, type = "text/plain; charset=utf-8") {
  res.writeHead(code, { ...baseHeaders(), "Content-Type": type, "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooBig = false;
    const chunks = [];
    req.on("data", (c) => {
      if (tooBig) return;
      size += c.length;
      if (size > MAX_BODY) {
        tooBig = true;
        reject(Object.assign(new Error("body too large"), { code: 413 }));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => { if (!tooBig) resolve(Buffer.concat(chunks).toString("utf8")); });
    req.on("error", (e) => { if (!tooBig) reject(e); });
  });
}

const bad = (msg, code = 400) => Object.assign(new Error(msg), { code });

// Goal text is owner-written and can quote prompts, reports or folders, so
// nothing the status endpoint returns may carry a filesystem path or an email
// to the phone. Absolute paths (/a/b, /home/…, /tmp/…, /var/…) collapse to
// their last folder/file name ("…" when there is none) and ~/… to the same;
// emails become "[email]". Plain text is untouched. The path lookbehind keeps
// "a/b", "1/2" and "and/or" from matching.
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/g;
const PATH_RE = /(?<![\w/.-])(?:~(?:\/[^\s]*)?|\/[^\s]+)(?![\w])/g;
const TRAILING_PUNCT = /[.,;:!?)\]}'"`]+$/;

function lastPathName(p) {
  const core = p.replace(/\/+$/, "");
  const base = core.slice(Math.max(core.lastIndexOf("/"), core.lastIndexOf("\\")) + 1);
  return base === "" || base === "~" ? "…" : base;
}

export function redact(text) {
  return String(text ?? "")
    .replace(EMAIL_RE, "[email]")
    .replace(PATH_RE, (m) => {
      const trail = m.match(TRAILING_PUNCT);
      const core = trail ? m.slice(0, -trail[0].length) : m;
      return lastPathName(core) + (trail ? trail[0] : "");
    });
}

// Every string in the status payload is scrubbed — goal text, checklist items
// and notes, pause reasons, pace titles — so no path or email can leak.
function scrubStatus(v) {
  if (typeof v === "string") return redact(v);
  if (Array.isArray(v)) return v.map(scrubStatus);
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = scrubStatus(x);
    return out;
  }
  return v;
}

// A goal's folder: omitted means the last used one; otherwise it must be an
// existing absolute directory under the home folder.
function resolveGoalDir(dir, { home, lastDir }) {
  let target = dir;
  if (target === undefined || target === null || target === "") target = lastDir;
  if (target === undefined || target === null || target === "") throw bad("a folder is required");
  const raw = String(target);
  if (!path.isAbsolute(raw)) throw bad("the folder must be an absolute path");
  const abs = path.resolve(raw);
  const homeAbs = path.resolve(home);
  // Strictly under home: the home folder itself is never a project folder
  // (constance.mjs resolveDir refuses it too, with a plainer reason).
  if (!abs.startsWith(homeAbs + path.sep)) throw bad("the folder must be under the home folder");
  let st;
  try { st = fs.statSync(abs); } catch { throw bad("the folder does not exist"); }
  if (!st.isDirectory()) throw bad("the folder is not a directory");
  return abs;
}

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Constance</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { font: 16px/1.4 system-ui, sans-serif; margin: 0; padding: 16px; max-width: 40rem; margin-inline: auto; }
  h1 { font-size: 1.1rem; margin: 0 0 .5rem; }
  textarea, input, button { font: inherit; width: 100%; }
  textarea { min-height: 5rem; }
  input, textarea { padding: .5rem; border: 1px solid #8884; border-radius: 6px; background: transparent; color: inherit; }
  button { padding: .5rem; border: 1px solid #8884; border-radius: 6px; background: #8881; color: inherit; cursor: pointer; }
  .row { display: flex; gap: .5rem; margin: .5rem 0; }
  .row > * { flex: 1; }
  pre { white-space: pre-wrap; word-break: break-word; background: #8881; padding: .5rem; border-radius: 6px; overflow: auto; }
  .err { color: #d33; }
  [hidden] { display: none !important; }
</style></head>
<body>
<h1>Constance</h1>
<section id="gate">
  <p>Paste your token once.</p>
  <input id="token" type="password" autocomplete="off" placeholder="token">
  <div class="row"><button id="save">Unlock</button></div>
  <p class="err" id="gateErr"></p>
</section>
<section id="app" hidden>
  <pre id="status">loading…</pre>
  <div class="row">
    <button id="pause">Pause queue</button>
    <button id="resume">Resume queue</button>
  </div>
  <h1>Queue a goal</h1>
  <textarea id="goal" placeholder="What should Constance work on?"></textarea>
  <input id="dir" placeholder="folder (optional, absolute under home)">
  <div class="row"><button id="add">Add goal</button></div>
  <p class="err" id="appErr"></p>
</section>
<script>
  var TOKEN = localStorage.getItem("constance-phone-token") || "";
  var $ = function (id) { return document.getElementById(id); };
  function show(v) { $("gate").hidden = v; $("app").hidden = !v; }
  function refresh() {
    fetch("/api/status", { headers: auth(), cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("status " + r.status); return r.json(); })
      .then(function (s) { $("status").textContent = JSON.stringify(s, null, 2); })
      .catch(function (e) { $("appErr").textContent = String(e); });
  }
  function auth() { return { Authorization: "Bearer " + TOKEN }; }
  function post(url, body) {
    return fetch(url, { method: "POST", headers: Object.assign(auth(), { "Content-Type": "application/json" }), body: JSON.stringify(body || {}), cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error(url + " " + r.status); return r.json().catch(function () { return {}; }); });
  }
  $("save").onclick = function () {
    TOKEN = $("token").value.trim();
    if (!TOKEN) { $("gateErr").textContent = "empty"; return; }
    localStorage.setItem("constance-phone-token", TOKEN);
    refresh(); show(true);
  };
  $("pause").onclick = function () { post("/api/pause").then(refresh).catch(function (e) { $("appErr").textContent = String(e); }); };
  $("resume").onclick = function () { post("/api/resume").then(refresh).catch(function (e) { $("appErr").textContent = String(e); }); };
  $("add").onclick = function () {
    var body = { text: $("goal").value };
    var dir = $("dir").value.trim();
    if (dir) body.dir = dir;
    post("/api/goal", body).then(function () { $("goal").value = ""; refresh(); }).catch(function (e) { $("appErr").textContent = String(e); });
  };
  if (TOKEN) { show(true); refresh(); } else { show(false); }
</script>
</body></html>`;

// The request listener, over a mutable ctx (blockedUntil, badTimes, lastDir) so a
// test can drive it with injected deps and no real socket.
export function createHandler(ctx) {
  const { deps, token } = ctx;
  return async function handler(req, res) {
    const now = Date.now();
    let pathname = "/";
    try { pathname = new URL(req.url, `http://${LOOPBACK}`).pathname; } catch { pathname = "/"; }

    // The bootstrap page is the only open route: it carries no data, and the
    // phone can't send a token it hasn't been given yet.
    if (req.method === "GET" && pathname === "/") return sendText(res, 200, PAGE, "text/html; charset=utf-8");

    if (now < ctx.blockedUntil) return sendJson(res, 429, { error: "too many bad tokens, try again later" });

    const m = /^Bearer\s+(.+)$/i.exec(String(req.headers["authorization"] || ""));
    const provided = m ? m[1] : null;
    if (!provided || !safeEqual(provided, token)) {
      ctx.badTimes.push(now);
      while (ctx.badTimes.length && now - ctx.badTimes[0] > BAD_WINDOW_MS) ctx.badTimes.shift();
      if (ctx.badTimes.length >= BAD_LIMIT) {
        ctx.blockedUntil = now + BLOCK_MS;
        return sendJson(res, 429, { error: "too many bad tokens" });
      }
      return sendJson(res, 401, { error: "unauthorized" });
    }

    try {
      if (req.method === "GET" && pathname === "/api/status") return sendJson(res, 200, scrubStatus(await deps.status()));

      if (req.method === "POST" && pathname === "/api/goal") {
        const ct = String(req.headers["content-type"] || "");
        if (ct && !/application\/json/i.test(ct)) throw bad("JSON only", 415);
        const raw = await readBody(req);
        let body;
        try { body = JSON.parse(raw); } catch { throw bad("invalid JSON"); }
        if (!body || typeof body !== "object") throw bad("invalid JSON");
        const text = String(body.text ?? "").trim();
        if (text.length < GOAL_MIN || text.length > GOAL_MAX) throw bad(`text must be ${GOAL_MIN}-${GOAL_MAX} characters`);
        const dir = resolveGoalDir(body.dir, { home: deps.home, lastDir: ctx.lastDir });
        const goal = await deps.addGoal({ text, dir });
        ctx.lastDir = dir;
        return sendJson(res, 200, { ok: true, goal: goal ?? { text, dir } });
      }

      // pause/resume take no fields but still get the same 16 KB body cap as /api/goal.
      if (req.method === "POST" && pathname === "/api/pause") { await readBody(req); await deps.pause(); return sendJson(res, 200, { ok: true }); }
      if (req.method === "POST" && pathname === "/api/resume") { await readBody(req); await deps.resume(); return sendJson(res, 200, { ok: true }); }

      return sendJson(res, 404, { error: "not found" });
    } catch (e) {
      const code = e && e.code === 413 ? 413 : e && e.code === 415 ? 415 : 400;
      return sendJson(res, code, { error: (e && e.message) || "bad request" });
    }
  };
}

function makeCtx({ stateDir, settings, deps = {}, token }) {
  const d = {
    home: os.homedir(),
    addGoal: () => { throw bad("addGoal not wired"); },
    pause: () => {},
    resume: () => {},
    status: () => ({}),
    ...deps,
  };
  const lastDir = typeof d.lastDir === "function" ? d.lastDir() : d.lastDir ?? null;
  return { deps: d, token: token ?? readToken(stateDir), blockedUntil: 0, badTimes: [], lastDir };
}

// Start the server. Returns { close, port, off }. When the feature is off it
// binds nothing and port is null.
export function startPhone({ stateDir, settings, port = 8765, host = LOOPBACK, deps = {} } = {}) {
  if (!settings || settings.constancePhone !== true) return { close() {}, port: null, off: true };
  if (host !== LOOPBACK) throw new Error("the phone server binds only to 127.0.0.1");
  const ctx = makeCtx({ stateDir, settings, deps });
  const server = http.createServer((req, res) => {
    createHandler(ctx)(req, res).catch(() => { try { res.destroy(); } catch {} });
  });
  let boundPort = port;
  const ready = new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, LOOPBACK, () => {
      const addr = server.address();
      if (addr && typeof addr === "object") boundPort = addr.port;
      resolve();
    });
  });
  return {
    close: () => new Promise((r) => server.close(() => r())),
    get port() { return boundPort; },
    ready,
    off: false,
  };
}

// CLI: `node bin/constance-phone.mjs serve|token`. serve wires the real thing:
// goals add/pause/resume run the same `constance.mjs goals` commands the panel's
// buttons run (queue append + log line + auto-start, owner pause via
// holdQueue/releaseQueue), and status reads the same pace() reading `C pace`
// uses plus the checklist line and job counts.
const SELF = path.join(path.dirname(fileURLToPath(import.meta.url)), "constance.mjs");
// Same PATH the constance commands give their children (~/.local/bin first), so a
// `goals` run that starts the driver finds every CLI it needs.
const CHILD_ENV = { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH || ""}` };

// One `constance.mjs goals <sub> ...` run, exactly what `C goals` and the panel
// buttons do. Throws with the command's own message on failure.
function goalsRun(sub, args = []) {
  const r = spawnSync(process.execPath, [SELF, "goals", sub, ...args], { env: CHILD_ENV, encoding: "utf8", timeout: 60e3 });
  if (r.error) throw new Error(`could not run goals ${sub}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(String(r.stderr || r.stdout || `goals ${sub} failed`).trim());
}

async function main() {
  const { stateDir, openStore } = await import("./constance-jobs.mjs");
  const dir = stateDir();
  const cmd = process.argv[2] || "serve";
  if (cmd === "token") {
    process.stdout.write(readToken(dir) + "\n");
    return;
  }
  if (cmd !== "serve") {
    process.stderr.write("usage: constance-phone.mjs serve|token\n");
    process.exitCode = 2;
    return;
  }
  // The canonical settings.json sits next to the constance state dir
  // (<state>/omarchy/agent-usage-tabs/settings.json — the file readSettings()
  // and the panel's switches use), not inside it.
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(path.join(path.dirname(dir), "settings.json"), "utf8")) || {}; } catch {}
  const { readGoalQueue } = await import("./constance-goalqueue.mjs");
  const { checklist } = await import("./constance-checklist.mjs");
  // paceNow/freshData/asAccepted from constance-ctx: the same reading `C pace`
  // prints (freshData refreshes data.json when it's over 5 minutes old, exactly
  // like the pace command) and the same merged->accepted view the driver's
  // checklist checks use.
  const { paceNow, freshData, asAccepted } = await import("./constance-ctx.mjs");
  const deps = {
    home: os.homedir(),
    lastDir: () => { const g = readGoalQueue(dir).goals; return g.length ? g[g.length - 1].dir : null; },
    // --source phone marks the goal needsApproval: it queues but never starts
    // until the owner approves it on the laptop ("goals approve ID").
    addGoal: ({ text, dir: folder }) => { goalsRun("add", ["--goal", text, "--dir", folder, "--source", "phone"]); return { text, dir: folder, needsApproval: true }; },
    pause: () => { goalsRun("pause"); },
    resume: () => { goalsRun("resume"); },
    status: () => {
      const s = openStore(dir).read();
      const q = readGoalQueue(dir);
      const goal = s.goal && typeof s.goal === "object" && !Array.isArray(s.goal) ? s.goal : null;
      // jobs.json is hand-editable: skip entries that aren't objects, like ctx's cleanState.
      const rawJobs = (Array.isArray(s.jobs) ? s.jobs : []).filter((j) => j && typeof j === "object");
      const jobs = asAccepted(rawJobs);
      const list = goal ? checklist(goal, jobs) : { items: [], done: 0, total: 0, line: "" };
      const counts = { running: 0, held: 0, finished: 0, other: 0 };
      for (const j of rawJobs) {
        if (j.status === "running" || j.status === "held" || j.status === "finished") counts[j.status]++;
        else counts.other++;
      }
      return {
        goal: goal ? { text: goal.text, items: list.items, done: list.done, total: list.total, line: list.line } : null,
        jobs: counts,
        paused: { owner: q.ownerPaused, reason: q.paused },
        pace: paceNow(freshData()),
      };
    },
  };
  const phone = startPhone({ stateDir: dir, settings, deps });
  if (phone.off) { process.stderr.write("phone control is off (set constancePhone: true in settings.json)\n"); process.exitCode = 1; return; }
  await phone.ready;
  process.stdout.write(`phone control on 127.0.0.1:${phone.port}\n`);
  const stop = () => phone.close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) main().catch((e) => { process.stderr.write(String(e && e.message || e) + "\n"); process.exitCode = 1; });