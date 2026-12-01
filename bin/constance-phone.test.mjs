// The phone-control server: off unless enabled, loopback-only, bearer-token auth
// with a 5-bad-tokens-then-429 rule, and the four endpoints. Driven over a real
// socket on port 0 with injected deps, a fake home and fake state dir — never the
// real keyring, never the real queue.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { startPhone, readToken, tokenFile, redact } from "./constance-phone.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "constance-phone-"));
const home = tmp();
const proj = path.join(home, "proj");
fs.mkdirSync(proj);
const stateDir = tmp();

// A tiny request helper over node:http so a test can send exact headers/bodies.
function req(port, { method = "GET", path: p = "/", token, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (token !== undefined) h["Authorization"] = "Bearer " + token;
    if (body !== undefined && h["Content-Type"] === undefined) h["Content-Type"] = "application/json";
    const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: h }, (res) => {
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
    if (body !== undefined) r.write(typeof body === "string" ? body : JSON.stringify(body));
    r.end();
  });
}

// --- token file: created 0600, base64url, stable ---
const t1 = readToken(stateDir);
assert.equal(t1.length > 0, true, "a token is generated");
assert.deepEqual(readToken(stateDir), t1, "the token is stable across reads");
const st = fs.statSync(tokenFile(stateDir));
assert.equal(st.mode & 0o777, 0o600, "the token file is 0600");

// --- off unless constancePhone: true ---
const off = startPhone({ stateDir, settings: {}, deps: {} });
assert.equal(off.off, true, "off without the setting");
assert.equal(off.port, null, "nothing bound when off");
off.close();
const off2 = startPhone({ stateDir, settings: { constancePhone: false }, deps: {} });
assert.equal(off2.off, true, "explicit false is off");
off2.close();

// --- refuses any host but loopback ---
assert.throws(() => startPhone({ stateDir, settings: { constancePhone: true }, host: "0.0.0.0", deps: {} }), /127\.0\.0\.1/);

// --- a fresh server for the happy path (the auth-failure server blocks) ---
const calls = { add: [], pause: 0, resume: 0, status: 0 };
const statusObj = {
  goal: { text: "do a thing", items: [{ n: 1, text: "a", state: "done" }], done: 1, total: 1 },
  jobs: { running: 1, held: 0, finished: 2, other: 0 },
  paused: { owner: false, reason: "" },
  pace: { windows: [{ title: "Session", used: 0.5 }] },
};
const deps = {
  home,
  lastDir: proj,
  addGoal: (g) => { calls.add.push(g); return { id: "g1", ...g }; },
  pause: () => { calls.pause++; },
  resume: () => { calls.resume++; },
  status: () => { calls.status++; return statusObj; },
};
const good = startPhone({ stateDir, settings: { constancePhone: true }, port: 0, deps });
await good.ready;
assert.equal(good.off, false, "on with the setting");
assert.equal(good.port > 0, true, "bound to an ephemeral port");
assert.equal(fs.readFileSync(tokenFile(stateDir), "utf8").trim(), t1, "same token file reused");

// the bootstrap page is open, carries no data, and sets the no-store/nosniff headers
const page = await req(good.port, { method: "GET", path: "/" });
assert.equal(page.status, 200, "GET / needs no token");
assert.match(page.headers["content-type"], /text\/html/);
assert.equal(page.headers["cache-control"], "no-store", "no-store on every response");
assert.equal(page.headers["x-content-type-options"], "nosniff", "nosniff on every response");
assert.equal(page.headers["access-control-allow-origin"], undefined, "no CORS header");
assert.match(page.text, /localStorage/, "the page keeps the token in localStorage");

// every other route needs the token
assert.equal((await req(good.port, { path: "/api/status" })).status, 401, "no token -> 401");
assert.equal((await req(good.port, { path: "/api/status", token: "wrong" })).status, 401, "wrong token -> 401");

// status with the right token
const s = await req(good.port, { path: "/api/status", token: t1 });
assert.equal(s.status, 200, "status with the token");
assert.deepEqual(s.json, statusObj, "status passes deps.status() through");
assert.equal(calls.status, 1, "the status reader was used");

// pause / resume hit the owner's queue pause
assert.equal((await req(good.port, { method: "POST", path: "/api/pause", token: t1 })).status, 200);
assert.equal((await req(good.port, { method: "POST", path: "/api/resume", token: t1 })).status, 200);
assert.equal(calls.pause, 1, "pause called once");
assert.equal(calls.resume, 1, "resume called once");

// goal with an explicit folder under home
const g1 = await req(good.port, { method: "POST", path: "/api/goal", token: t1, body: { text: "build it", dir: proj } });
assert.equal(g1.status, 200, "a valid goal is accepted");
assert.deepEqual(calls.add[0], { text: "build it", dir: proj }, "addGoal got the text and folder");

// goal with the folder omitted uses the last used one
const g2 = await req(good.port, { method: "POST", path: "/api/goal", token: t1, body: { text: "next" } });
assert.equal(g2.status, 200, "omitted folder uses lastDir");
assert.deepEqual(calls.add[1], { text: "next", dir: proj }, "lastDir filled in");

// goal validation
assert.equal((await req(good.port, { method: "POST", path: "/api/goal", token: t1, body: { text: "  ", dir: proj } })).status, 400, "empty text");
assert.equal((await req(good.port, { method: "POST", path: "/api/goal", token: t1, body: { text: "x".repeat(4001), dir: proj } })).status, 400, "text too long");
assert.equal((await req(good.port, { method: "POST", path: "/api/goal", token: t1, body: { text: "x", dir: "relative/path" } })).status, 400, "relative folder refused");
assert.equal((await req(good.port, { method: "POST", path: "/api/goal", token: t1, body: { text: "x", dir: "/etc" } })).status, 400, "folder outside home refused");
assert.equal((await req(good.port, { method: "POST", path: "/api/goal", token: t1, body: { text: "x", dir: path.join(home, "nope") } })).status, 400, "missing folder refused");

// body limit, JSON only, bad JSON, unknown route
assert.equal((await req(good.port, { method: "POST", path: "/api/goal", token: t1, body: "y".repeat(20000), headers: { "Content-Type": "application/json" } })).status, 413, "body over 16 KB -> 413");
assert.equal((await req(good.port, { method: "POST", path: "/api/goal", token: t1, body: "text=x", headers: { "Content-Type": "application/x-www-form-urlencoded" } })).status, 415, "non-JSON content type -> 415");
assert.equal((await req(good.port, { method: "POST", path: "/api/goal", token: t1, body: "{not json", headers: { "Content-Type": "application/json" } })).status, 400, "invalid JSON -> 400");
assert.equal((await req(good.port, { path: "/api/nope", token: t1 })).status, 404, "unknown route -> 404");

good.close();

// --- 5 bad tokens in 60 s -> 429 for 60 s ---
const bad = startPhone({ stateDir, settings: { constancePhone: true }, port: 0, deps });
await bad.ready;
for (let i = 0; i < 4; i++) {
  assert.equal((await req(bad.port, { path: "/api/status", token: "nope" })).status, 401, `bad token ${i + 1} -> 401`);
}
assert.equal((await req(bad.port, { path: "/api/status", token: "nope" })).status, 429, "the 5th bad token -> 429");
assert.equal((await req(bad.port, { path: "/api/status", token: t1 })).status, 429, "blocked: even the right token -> 429 for 60 s");
assert.equal((await req(bad.port, { method: "GET", path: "/" })).status, 200, "the bootstrap page still loads while blocked");
bad.close();

// --- redact: paths collapse to their last name, emails to [email] ---
assert.equal(redact("fix /home/example-user/proj/x.mjs now"), "fix x.mjs now", "absolute path -> last name");
assert.equal(redact("see ~/code/app and /tmp/scratch/f.txt"), "see app and f.txt", "~ and /tmp paths");
assert.equal(redact("under /var/tmp/deep/nested/dir/"), "under dir", "trailing slash keeps the last folder");
assert.equal(redact("mail bob@example.com or root@host.org.uk"), "mail [email] or [email]", "emails");
assert.equal(redact("plain text, ratios 1/2 and a/b stay"), "plain text, ratios 1/2 and a/b stay", "plain text unchanged");
assert.equal(redact("ends with /a/b."), "ends with b.", "sentence punctuation survives");
assert.equal(redact("no secrets"), "no secrets", "plain string unchanged");

// --- /api/status never returns a path or an email, even in goal text ---
const dirty = startPhone({
  stateDir,
  settings: { constancePhone: true },
  port: 0,
  deps: {
    home,
    status: () => ({
      goal: {
        text: "work in /home/example-user/secret-proj, mail owner@example.com",
        items: [
          { n: 1, text: "edit ~/code/app/main.mjs", state: "todo", note: "see /tmp/scratch-out" },
          { n: 2, text: "plain item", state: "done" },
        ],
        done: 1,
        total: 2,
        line: "1 of 2 done",
      },
      jobs: { running: 0, held: 0, finished: 1, other: 0 },
      paused: { owner: false, reason: "" },
      pace: { windows: [{ title: "Session", used: 0.5 }] },
    }),
  },
});
await dirty.ready;
const ds = await req(dirty.port, { path: "/api/status", token: t1 });
dirty.close();
assert.equal(ds.status, 200, "dirty status still answers 200");
assert.equal(ds.text.includes("/home/"), false, "no /home/ anywhere in the status response");
assert.equal(ds.text.includes("@"), false, "no @ anywhere in the status response");
assert.equal(ds.json.goal.text, "work in secret-proj, mail [email]", "goal text keeps only the last folder name");
assert.equal(ds.json.goal.items[0].text, "edit main.mjs", "item text redacted");
assert.equal(ds.json.goal.items[0].note, "see scratch-out", "item note redacted");
assert.equal(ds.json.goal.items[1].text, "plain item", "plain item text unchanged");

console.log("constance-phone.test.mjs ok");