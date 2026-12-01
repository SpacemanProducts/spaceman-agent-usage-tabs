// constance-phone.harden.test.mjs — the phone-hardening pass, driven through
// the real startPhone server on a real socket with a fake home, fake state
// dir and injected deps. Covers: Host-header check, frame-ancestors headers,
// per-request token re-reads (edit/delete/mode), the no-Authorization-header
// lockout exemption, hidden/secret/symlinked goal folders, fixed error
// messages, and redact() on paths containing spaces.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { startPhone, readToken, tokenFile, redact, currentToken } from "./constance-phone.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "constance-phone-harden-"));
const home = tmp();
const stateDir = tmp();
const proj = path.join(home, "proj");
fs.mkdirSync(proj);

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

// --- phone stays off by default ---
{
  const off = startPhone({ stateDir, settings: {}, deps: {} });
  assert.equal(off.off, true, "off without constancePhone: true");
  assert.equal(off.port, null, "nothing bound when off");
  off.close();
}

const token = readToken(stateDir);
const calls = { add: [] };
const deps = {
  home,
  lastDir: proj,
  addGoal: (g) => { calls.add.push(g); return { id: "g1", ...g }; },
  pause: () => {},
  resume: () => {},
  status: () => ({ goal: null, jobs: {}, paused: {}, pace: {} }),
};
const srv = startPhone({ stateDir, settings: { constancePhone: true }, port: 0, deps });
await srv.ready;
const port = srv.port;

// --- Host header: only 127.0.0.1/localhost on this port get through ---
assert.equal((await req(port, { path: "/api/status", token, headers: { Host: "evil.example.com" } })).status, 403, "foreign Host -> 403");
assert.equal((await req(port, { path: "/", headers: { Host: "evil.example.com" } })).status, 403, "foreign Host refused even on the open page");
assert.equal((await req(port, { path: "/api/status", token, headers: { Host: `127.0.0.1:${port + 1}` } })).status, 403, "right name, wrong port -> 403");
assert.equal((await req(port, { path: "/api/status", token, headers: { Host: "localhost" } })).status, 200, "localhost without a port is fine");
assert.equal((await req(port, { path: "/api/status", token, headers: { Host: `localhost:${port}` } })).status, 200, "localhost:port works");
assert.equal((await req(port, { path: "/api/status", token })).status, 200, "the default Host (127.0.0.1:port) works");

// --- frame headers on every response ---
const page = await req(port, { path: "/" });
assert.equal(page.headers["x-frame-options"], "DENY", "X-Frame-Options DENY on the page");
assert.equal(page.headers["content-security-policy"], "frame-ancestors 'none'", "CSP frame-ancestors on the page");
const st = await req(port, { path: "/api/status", token });
assert.equal(st.headers["x-frame-options"], "DENY", "X-Frame-Options DENY on the API");
assert.equal(st.headers["content-security-policy"], "frame-ancestors 'none'", "CSP frame-ancestors on the API");

// --- requests with no Authorization header never count toward the lockout ---
for (let i = 0; i < 10; i++) {
  assert.equal((await req(port, { path: "/favicon.ico" })).status, 401, `bare probe ${i + 1} -> 401`);
  assert.equal((await req(port, { path: "/api/status" })).status, 401, `no-header status ${i + 1} -> 401`);
}
// Ten headerless requests must not have counted: the first real bad token is
// still a plain 401, and the lockout still takes exactly 5 bad tokens.
assert.equal((await req(port, { path: "/api/status", token: "wrong" })).status, 401, "first bad token after the probe flood -> 401, not 429");
assert.equal((await req(port, { path: "/api/status", token: "wrong" })).status, 401, "bad token 2 -> 401");
assert.equal((await req(port, { path: "/api/status", token: "wrong" })).status, 401, "bad token 3 -> 401");
assert.equal((await req(port, { path: "/api/status", token: "wrong" })).status, 401, "bad token 4 -> 401");
assert.equal((await req(port, { path: "/api/status", token: "wrong" })).status, 429, "bad token 5 -> 429: the lockout still takes exactly 5");
// NOTE: this server is now blocked for 60 s — everything below uses a fresh one.
srv.close();

// --- token file is re-read on every request ---
const srv2 = startPhone({ stateDir, settings: { constancePhone: true }, port: 0, deps });
await srv2.ready;
const port2 = srv2.port;
const t0 = fs.readFileSync(tokenFile(stateDir), "utf8").trim();
assert.equal((await req(port2, { path: "/api/status", token: t0 })).status, 200, "original token works");

// Editing the file revokes the old token at once.
const t1 = "edited-token-" + "x".repeat(20);
fs.writeFileSync(tokenFile(stateDir), t1 + "\n", { mode: 0o600 });
assert.equal((await req(port2, { path: "/api/status", token: t0 })).status, 401, "old token dead after the file changed");
assert.equal((await req(port2, { path: "/api/status", token: t1 })).status, 200, "the new token works immediately");
assert.equal(currentToken(stateDir), t1, "currentToken sees the edit");

// Deleting the file revokes too: the next request recreates it with a fresh
// random token, so the previous one is dead.
fs.rmSync(tokenFile(stateDir));
assert.equal((await req(port2, { path: "/api/status", token: t1 })).status, 401, "token dead after the file was deleted");
const t2 = fs.readFileSync(tokenFile(stateDir), "utf8").trim();
assert.notEqual(t2, t1, "a fresh token was generated");
assert.equal((await req(port2, { path: "/api/status", token: t2 })).status, 200, "the recreated token works");

// A token file that is not exactly 0600 is refused, even with the right token.
fs.chmodSync(tokenFile(stateDir), 0o644);
assert.equal((await req(port2, { path: "/api/status", token: t2 })).status, 401, "0644 token file -> 401 even with the right token");
fs.chmodSync(tokenFile(stateDir), 0o600);
assert.equal((await req(port2, { path: "/api/status", token: t2 })).status, 200, "back to 0600 -> works again");
srv2.close();

// --- hidden and secret folders are refused as goal dirs ---
const srv3 = startPhone({ stateDir, settings: { constancePhone: true }, port: 0, deps });
await srv3.ready;
const port3 = srv3.port;
const t3 = fs.readFileSync(tokenFile(stateDir), "utf8").trim();
for (const d of [".hidden", "proj/.hidden", "secrets", "credentials", ".ssh", ".gnupg"]) {
  const p = path.join(home, d);
  fs.mkdirSync(p, { recursive: true });
  const r = await req(port3, { method: "POST", path: "/api/goal", token: t3, body: { text: "x", dir: p } });
  assert.equal(r.status, 400, `${d} refused`);
}
// "My Secrets" is not in the denylist (only exact names are) and does not
// start with ".", so it must be accepted like any normal folder.
{
  const p = path.join(home, "My Secrets");
  fs.mkdirSync(p, { recursive: true });
  const r = await req(port3, { method: "POST", path: "/api/goal", token: t3, body: { text: "ok", dir: p } });
  assert.equal(r.status, 200, "a normal folder with a capitalised name is fine");
}

// Symlinks: outside home, into a hidden folder, and a good one.
const outside = tmp();
fs.symlinkSync(outside, path.join(home, "link-out"));
fs.mkdirSync(path.join(home, ".ssh"), { recursive: true });
fs.symlinkSync(path.join(home, ".ssh"), path.join(home, "link-hidden"));
fs.symlinkSync(proj, path.join(home, "link-ok"));
{
  const r1 = await req(port3, { method: "POST", path: "/api/goal", token: t3, body: { text: "x", dir: path.join(home, "link-out") } });
  assert.equal(r1.status, 400, "symlink resolving outside home refused");
  const r2 = await req(port3, { method: "POST", path: "/api/goal", token: t3, body: { text: "x", dir: path.join(home, "link-hidden") } });
  assert.equal(r2.status, 400, "symlink resolving into .ssh refused");
  const r3 = await req(port3, { method: "POST", path: "/api/goal", token: t3, body: { text: "x", dir: path.join(home, "link-ok") } });
  assert.equal(r3.status, 200, "symlink to a normal folder under home works");
}
srv3.close();

// --- errors are fixed plain messages, never raw e.message ---
{
  const leak = startPhone({
    stateDir,
    settings: { constancePhone: true },
    port: 0,
    deps: { home, status: () => { throw new Error(`boom at ${home}/secret-dir/internal`); } },
  });
  await leak.ready;
  const t4 = fs.readFileSync(tokenFile(stateDir), "utf8").trim();
  const r = await req(leak.port, { path: "/api/status", token: t4 });
  leak.close();
  assert.equal(r.status, 400, "a throwing dep -> 400");
  assert.equal(r.json && r.json.error, "bad request", "fixed message, not e.message");
  assert.equal(r.text.includes("secret-dir"), false, "no path leaked in the error");
  assert.equal(r.text.includes("boom"), false, "no exception text leaked");
}

// --- redact() redacts whole paths containing spaces ---
{
  const spaced = path.join(home, "My Documents");
  fs.mkdirSync(spaced);
  fs.writeFileSync(path.join(spaced, "report final.txt"), "x");
  const deep = path.join(spaced, "sub dir");
  fs.mkdirSync(deep);
  assert.equal(
    redact(`see ${spaced}/report final.txt now`, home),
    "see report final.txt now",
    "an existing path with spaces collapses to its last name",
  );
  assert.equal(
    redact(`work in ${deep} and then rest`, home),
    "work in sub dir and then rest",
    "a space in a middle segment is handled",
  );
  // A space-containing match that does NOT exist falls back to the old
  // no-space behaviour, so ordinary prose keeps its words.
  assert.equal(
    redact("go to /the store and buy /milk today"),
    "go to the store and buy milk today",
    "unverifiable space paths fall back, prose is not eaten",
  );
  // Tilde paths resolve against the given home.
  assert.equal(redact("edit ~/My Documents/x.txt", home), "edit x.txt", "~/ path with spaces");
}

console.log("constance-phone.harden.test.mjs ok");
