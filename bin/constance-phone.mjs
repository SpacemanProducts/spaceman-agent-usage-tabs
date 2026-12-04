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
//     The file is re-read on every request, so deleting or editing it revokes
//     the old token at once; a file that is not exactly 0600 is refused.
//   - The Host header must be 127.0.0.1 or localhost on this port, plus any
//     exact *.ts.net names in settings.json constancePhoneHosts (or the
//     CONSTANCE_PHONE_HOSTS env var, comma-separated, which overrides the
//     setting) — Tailscale Serve forwards requests under the tailnet name.
//     Anything else (a DNS-rebinding name, an unlisted host, a wrong port, no
//     Host at all) is refused, so a rebinding page can't reach the API.
//     Requests with no Authorization header (favicon, probes) get 401 but
//     never count toward the lockout.
//   - After 5 bad tokens in 60 s from any client, every protected request gets
//     429 for 60 s.
//   - Bodies are capped at 16 KB, JSON only; no CORS; Cache-Control no-store;
//     X-Content-Type-Options nosniff, X-Frame-Options DENY and
//     Content-Security-Policy frame-ancestors 'none' on every response.
//   - Goal folders must be real directories under home: hidden or secret
//     segments (any "."-prefixed name, secrets/, credentials/, .ssh/, .gnupg/)
//     and symlinks resolving outside home or into such a folder are refused.
//
// The status object the page renders (from deps.status()) is:
//   { goal: { text, status, needsOwner, items: [{ n, text, state }], done, total, line } | null,
//     jobs: { running, held, finished, other },
//     paused: { owner: boolean, reason: string },
//     queue: { goals: [{ id, text, dir, state }] } — state is "pending", or
//       "waiting-owner" for a needsApproval goal still waiting on the laptop,
//     attention: { needsOwner: string, waitingApproval: number } — the banner
//       at the top of the page: why the last goal needs the owner ("" when it
//       doesn't) and how many queued goals still wait for laptop approval,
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

// Extra Host names the phone may use, for Tailscale Serve: exact *.ts.net
// hostnames only — no port, no wildcard, no other domain. One DNS label is
// [a-z0-9] with inner hyphens; at least one label must precede "ts.net".
const TS_NET_LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const PHONE_HOST_RE = new RegExp(`^(?:${TS_NET_LABEL}\\.)+ts\\.net$`);

export function isPhoneHost(name) {
  return PHONE_HOST_RE.test(String(name ?? "").trim().toLowerCase());
}

// The allowed extra hosts, read once at startup: the CONSTANCE_PHONE_HOSTS
// env var (comma-separated) wins over settings.constancePhoneHosts (an
// array) whenever it is set to a non-blank value. Entries that are not exact
// *.ts.net names are ignored, and the result is deduplicated lower-case.
export function phoneHostList(settings, env) {
  const envSet = env !== undefined && String(env).trim() !== "";
  const items = envSet
    ? String(env).split(",")
    : Array.isArray(settings && settings.constancePhoneHosts) ? settings.constancePhoneHosts : [];
  const out = [];
  for (const x of items) {
    const n = String(x ?? "").trim().toLowerCase();
    if (isPhoneHost(n) && !out.includes(n)) out.push(n);
  }
  return out;
}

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

// The token as it is right now. The file is re-read on every request so
// deleting or changing it revokes the old token immediately; a file whose mode
// is not exactly 0600 is refused (returns null, so every request is
// unauthorized). A missing file is (re)created by readToken, which also
// revokes whatever token it used to hold.
export function currentToken(stateDir) {
  const file = tokenFile(stateDir);
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || (st.mode & 0o777) !== 0o600) return null;
    const t = fs.readFileSync(file, "utf8").trim();
    return t || null;
  } catch {
    try { return readToken(stateDir) || null; } catch { return null; }
  }
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a ?? ""), "utf8");
  const bb = Buffer.from(String(b ?? ""), "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

const baseHeaders = () => ({
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "frame-ancestors 'none'",
});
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
// A path segment may contain spaces ("My Documents/x"); whether such a match
// is trusted is decided per match in trustedPrefix — see redact().
const SEG = String.raw`[^\s/]+(?: +[^\s/]+)*`;
const PATH_RE = new RegExp(String.raw`(?<![\w/.-])(?:~(?:\/${SEG})*\/?|\/${SEG}(?:\/${SEG})*\/?)(?![\w])`, "g");
// The pre-spaces pattern, used as the fallback when a space-containing match
// can't be verified against the filesystem.
const STRICT_PATH_RE = /(?<![\w/.-])(?:~(?:\/[^\s]*)?|\/[^\s]+)(?![\w])/g;
const TRAILING_PUNCT = /[.,;:!?)\]}'"`]+$/;

function lastPathName(p) {
  const core = p.replace(/\/+$/, "");
  const base = core.slice(Math.max(core.lastIndexOf("/"), core.lastIndexOf("\\")) + 1);
  return base === "" || base === "~" ? "…" : base;
}

const redactOne = (m) => {
  const trail = m.match(TRAILING_PUNCT);
  const core = trail ? m.slice(0, -trail[0].length) : m;
  return lastPathName(core) + (trail ? trail[0] : "");
};

// A path containing spaces is only redacted whole when its space-carrying
// segments exist on disk — otherwise "see /the store and buy /milk" would
// collapse to "milk". trustedPrefix returns the longest verifiable prefix of
// the match plus the unverified remainder; the last segment may be trimmed
// word by word ("report final.txt now" -> "report final.txt" + " now"). What
// can't be verified falls back to the strict no-space pattern, which is
// exactly the old behaviour.
function trustedPrefix(core, home) {
  if (!core.includes(" ")) return { core, rest: "" };
  const segs = core.split("/");
  let out = segs[0];        // prefix of core that is trusted so far
  let check = null;         // matching filesystem path (null = filesystem root)
  let verified = false;     // at least one space segment proved to exist
  if (segs[0] === "~") check = home || os.homedir();
  for (let i = 1; i < segs.length; i++) {
    const seg = segs[i];
    const corePrefix = out + "/" + seg;
    const checkPrefix = check === null ? "/" + seg : check + "/" + seg;
    if (!seg.includes(" ")) {
      out = corePrefix;
      check = checkPrefix;
      continue;
    }
    if (fs.existsSync(checkPrefix)) {
      out = corePrefix;
      check = checkPrefix;
      verified = true;
      continue;
    }
    // Last segment: try dropping trailing words until something exists.
    if (i === segs.length - 1) {
      const words = seg.split(/ +/);
      for (let k = words.length - 1; k >= 1; k--) {
        const candSeg = words.slice(0, k).join(" ");
        const candCheck = checkPrefix.slice(0, checkPrefix.length - seg.length) + candSeg;
        if (fs.existsSync(candCheck)) {
          const candCore = out + "/" + candSeg;
          return { core: candCore, rest: core.slice(candCore.length) };
        }
      }
    }
    // Unverifiable: without a single proven segment the strict no-space pass
    // does a better job (it collapses to the basename); with one, the proven
    // prefix is still worth keeping and the rest is treated as prose.
    return verified ? { core: out, rest: core.slice(out.length) } : { core: "", rest: core };
  }
  return { core, rest: "" };
}

export function redact(text, home) {
  return String(text ?? "")
    .replace(EMAIL_RE, "[email]")
    .replace(PATH_RE, (m) => {
      const trail = m.match(TRAILING_PUNCT);
      const core = trail ? m.slice(0, -trail[0].length) : m;
      const { core: tCore, rest } = trustedPrefix(core, home);
      if (tCore === core) return redactOne(m);
      if (tCore === "" || tCore === "~") return core.replace(STRICT_PATH_RE, redactOne) + (trail ? trail[0] : "");
      // The remainder is prose (or path fragments the strict pass still
      // scrubs); a "/" boundary becomes a space so words don't jam together.
      const r = rest.replace(STRICT_PATH_RE, redactOne);
      return lastPathName(tCore) + (rest.startsWith("/") ? " " : "") + r + (trail ? trail[0] : "");
    });
}

// Every string in the status payload is scrubbed — goal text, checklist items
// and notes, pause reasons, pace titles — so no path or email can leak.
function scrubStatus(v, home) {
  if (typeof v === "string") return redact(v, home);
  if (Array.isArray(v)) return v.map((x) => scrubStatus(x, home));
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = scrubStatus(x, home);
    return out;
  }
  return v;
}

// Folder names a phone goal must never point at: anything starting with "."
// plus a short list of secret-sounding names that don't start with one.
const SECRET_DIR_NAMES = new Set(["secrets", "credentials", ".ssh", ".gnupg"]);

// True when the part of `p` strictly under `root` holds a hidden or secret
// segment. Checking only below root keeps a dot in the home folder's own name
// from refusing everything.
function hasHiddenSegment(p, root) {
  const rel = p.startsWith(root) ? p.slice(root.length) : p;
  return rel.split("/").some((s) => s.startsWith(".") || SECRET_DIR_NAMES.has(s.toLowerCase()));
}

// A goal's folder: omitted means the last used one; otherwise it must be an
// existing absolute directory under the home folder, with no hidden or secret
// segment, and no symlink resolving outside home or into such a folder.
function resolveGoalDir(dir, { home, lastDir }) {
  let target = dir;
  if (target === undefined || target === null || target === "") target = lastDir;
  if (target === undefined || target === null || target === "") {
    // The one validation message the phone is allowed to see verbatim.
    const e = bad("pick a folder");
    e.expose = true;
    throw e;
  }
  const raw = String(target);
  if (!path.isAbsolute(raw)) throw bad("the folder must be an absolute path");
  const abs = path.resolve(raw);
  const homeAbs = path.resolve(home);
  // Strictly under home: the home folder itself is never a project folder
  // (constance.mjs resolveDir refuses it too, with a plainer reason).
  if (!abs.startsWith(homeAbs + path.sep)) throw bad("the folder must be under the home folder");
  if (hasHiddenSegment(abs, homeAbs)) throw bad("the folder is not allowed");
  // realpath resolves every symlink in the path: the target must still be a
  // real directory under the real home, with no hidden or secret segment.
  let real;
  try { real = fs.realpathSync(abs); } catch { throw bad("the folder does not exist"); }
  let homeReal;
  try { homeReal = fs.realpathSync(homeAbs); } catch { homeReal = homeAbs; }
  if (!real.startsWith(homeReal + path.sep)) throw bad("the folder must be under the home folder");
  if (hasHiddenSegment(real, homeReal)) throw bad("the folder is not allowed");
  let st;
  try { st = fs.statSync(real); } catch { throw bad("the folder does not exist"); }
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
  #alert { border: 1px solid #d33; border-radius: 6px; padding: .5rem .75rem; margin-bottom: .5rem; white-space: pre-line; }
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
  <div id="alert" hidden></div>
  <pre id="status">loading…</pre>
  <div class="row">
    <button id="pause">Pause queue</button>
    <button id="resume">Resume queue</button>
  </div>
  <h1>Queued goals</h1>
  <ul id="queue"></ul>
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
      .then(function (s) { $("status").textContent = JSON.stringify(s, null, 2); renderQueue(s); renderAlert(s); })
      .catch(function (e) { $("appErr").textContent = String(e); });
  }
  // Read-only: the queue is shown, never edited — starting, approving or
  // reordering a goal stays on the laptop.
  function renderQueue(s) {
    var ul = $("queue");
    ul.innerHTML = "";
    var goals = (s && s.queue && s.queue.goals) || [];
    if (!goals.length) {
      var li = document.createElement("li");
      li.textContent = "nothing queued";
      ul.appendChild(li);
      return;
    }
    goals.forEach(function (g) {
      var li = document.createElement("li");
      li.textContent = String(g.text || "") + " — " + String(g.state || "pending");
      ul.appendChild(li);
    });
  }
  // The banner at the top: anything that needs the owner, said once, plainly.
  // Read-only like the rest of the page — approving stays on the laptop.
  function renderAlert(s) {
    var el = $("alert");
    var a = (s && s.attention) || {};
    var lines = [];
    if (a.needsOwner) lines.push("Needs you: " + String(a.needsOwner));
    if (a.waitingApproval > 0) lines.push(a.waitingApproval + " goal(s) waiting for your approval on the laptop");
    el.textContent = lines.join("\\n");
    el.hidden = lines.length === 0;
  }
  function auth() { return { Authorization: "Bearer " + TOKEN }; }
  function post(url, body) {
    return fetch(url, { method: "POST", headers: Object.assign(auth(), { "Content-Type": "application/json" }), body: JSON.stringify(body || {}), cache: "no-store" })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || (url + " " + r.status)); return j; }); });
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

// The Host header must name loopback on this server's port, or one of the
// configured *.ts.net names (ctx.extraHosts, a Set) — anything else (a
// DNS-rebinding domain, another port, no Host at all) is refused before any
// route runs. A missing port in the header is accepted: the name is what
// matters, and HTTP/1.0 clients may omit it.
function hostAllowed(hostHeader, port, extraHosts) {
  const m = /^([^:\s]+)(?::(\d+))?$/.exec(String(hostHeader || "").trim());
  if (!m) return false;
  const name = m[1].toLowerCase();
  if (name !== "127.0.0.1" && name !== "localhost" && !(extraHosts && extraHosts.has(name))) return false;
  return port === undefined || m[2] === undefined || Number(m[2]) === port;
}

// The request listener, over a mutable ctx (blockedUntil, badTimes, lastDir) so a
// test can drive it with injected deps and no real socket.
export function createHandler(ctx) {
  const { deps } = ctx;
  return async function handler(req, res) {
    const now = Date.now();
    let pathname = "/";
    try { pathname = new URL(req.url, `http://${LOOPBACK}`).pathname; } catch { pathname = "/"; }

    if (!hostAllowed(req.headers.host, ctx.port, ctx.extraHosts)) return sendJson(res, 403, { error: "forbidden host" });

    // The bootstrap page is the only open route: it carries no data, and the
    // phone can't send a token it hasn't been given yet.
    if (req.method === "GET" && pathname === "/") return sendText(res, 200, PAGE, "text/html; charset=utf-8");

    if (now < ctx.blockedUntil) return sendJson(res, 429, { error: "too many bad tokens, try again later" });

    const auth = req.headers["authorization"];
    const m = /^Bearer\s+(.+)$/i.exec(String(auth || ""));
    const provided = m ? m[1] : null;
    // The token file is re-read on every request (ctx.token, when injected,
    // wins for tests): editing or deleting it revokes the old token at once.
    const expected = ctx.token !== undefined ? ctx.token : currentToken(ctx.stateDir);
    if (!provided || !expected || !safeEqual(provided, expected)) {
      // Only a request that actually carried an Authorization header counts
      // toward the lockout — bare probes like /favicon.ico never do.
      if (auth !== undefined) {
        ctx.badTimes.push(now);
        while (ctx.badTimes.length && now - ctx.badTimes[0] > BAD_WINDOW_MS) ctx.badTimes.shift();
        if (ctx.badTimes.length >= BAD_LIMIT) {
          ctx.blockedUntil = now + BLOCK_MS;
          return sendJson(res, 429, { error: "too many bad tokens" });
        }
      }
      return sendJson(res, 401, { error: "unauthorized" });
    }

    try {
      if (req.method === "GET" && pathname === "/api/status") return sendJson(res, 200, scrubStatus(await deps.status(), deps.home));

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
      // Fixed plain messages only — an internal error's text (paths, stacks)
      // must never reach the phone.
      const code = e && e.code === 413 ? 413 : e && e.code === 415 ? 415 : 400;
      const msg = code === 413 ? "body too large" : code === 415 ? "JSON only" : e && e.expose ? String(e.message) : "bad request";
      return sendJson(res, code, { error: msg });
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
  // Allowed Host names beyond loopback, from settings.json
  // constancePhoneHosts or the CONSTANCE_PHONE_HOSTS env override — read
  // once here, at startup.
  const extraHosts = new Set(phoneHostList(settings, process.env.CONSTANCE_PHONE_HOSTS));
  // Create the token file once at startup if it's missing; after that the
  // handler re-reads it per request via currentToken (an injected ctx.token
  // still wins, for tests that drive createHandler directly).
  readToken(stateDir);
  const ctx = { deps: d, stateDir, blockedUntil: 0, badTimes: [], lastDir, extraHosts };
  if (token !== undefined) ctx.token = token;
  return ctx;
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
      ctx.port = boundPort;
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
      // Why the last goal needs the owner, in the same wording the summary
      // uses: the stored reason when it's a string, "needs owner" for a bare flag.
      const ownerWhy = !goal || !goal.needsOwner ? "" : typeof goal.needsOwner === "string" ? goal.needsOwner.trim() : "needs owner";
      const waitingApproval = q.goals.filter((g) => g.needsApproval === true).length;
      return {
        goal: goal ? { text: goal.text, status: goal.status ?? null, needsOwner: goal.needsOwner ?? null, items: list.items, done: list.done, total: list.total, line: list.line } : null,
        jobs: counts,
        paused: { owner: q.ownerPaused, reason: q.paused },
        // The queued goals, read-only: the phone can see each one's text and
        // state but has no route that approves, reorders or starts one.
        queue: {
          goals: q.goals.map((g) => ({
            id: g.id,
            text: g.text,
            dir: g.dir,
            state: g.needsApproval === true ? "waiting-owner" : "pending",
          })),
        },
        attention: { needsOwner: ownerWhy, waitingApproval },
        pace: paceNow(freshData()),
      };
    },
  };
  // CONSTANCE_PHONE_PORT overrides the default so tests can run `serve` on a
  // free port instead of colliding on 8765.
  const phone = startPhone({ stateDir: dir, settings, deps, port: Number(process.env.CONSTANCE_PHONE_PORT) || 8765 });
  if (phone.off) { process.stderr.write("phone control is off (set constancePhone: true in settings.json)\n"); process.exitCode = 1; return; }
  await phone.ready;
  process.stdout.write(`phone control on 127.0.0.1:${phone.port}\n`);
  const stop = () => phone.close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) main().catch((e) => { process.stderr.write(String(e && e.message || e) + "\n"); process.exitCode = 1; });