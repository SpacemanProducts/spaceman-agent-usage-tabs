// constance-phone.hosts.test.mjs — the Tailscale Serve host allowlist and the
// "pick a folder" goal error, driven through the real startPhone server on a
// real socket with a fake home, fake state dir and injected deps, plus the
// settings-set.mjs CLI in a throwaway HOME/XDG_STATE_HOME. Covers: a listed
// *.ts.net Host accepted, CONSTANCE_PHONE_HOSTS overriding the setting,
// rebinding-style names / unlisted hosts / wrong ports / missing Host refused,
// loopback behaviour unchanged, settings-set accepting and rejecting values,
// and the no-folder goal returning a readable "pick a folder" error.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startPhone, readToken, isPhoneHost, phoneHostList } from "./constance-phone.mjs";
import { applyPhoneHosts } from "./settings-set.mjs";
import { makeScratchDir } from "./scratch-root.mjs";

// Scratch dirs first (makeScratchDir resolves against the real environment),
// then point HOME and XDG_STATE_HOME at them so nothing touches the real home.
const fakeHome = makeScratchDir("phone-hosts-home-");
const fakeState = makeScratchDir("phone-hosts-state-");
assert.ok(fakeHome && fakeState, "scratch dirs made outside the plugin folder");
process.env.HOME = fakeHome;
process.env.XDG_STATE_HOME = fakeState;
delete process.env.CONSTANCE_PHONE_HOSTS;

const proj = path.join(fakeHome, "proj");
fs.mkdirSync(proj);
const stateDir = path.join(fakeState, "phone-state");

const TS = "desk.tail123.ts.net";
const TS2 = "other.tail123.ts.net";

function req(port, { method = "GET", path: p = "/", token, headers = {}, body, noHost = false } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (token !== undefined) h["Authorization"] = "Bearer " + token;
    if (body !== undefined && h["Content-Type"] === undefined) h["Content-Type"] = "application/json";
    const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: h, setHost: !noHost }, (res) => {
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

const calls = { add: 0 };
const deps = {
  home: fakeHome,
  lastDir: null,
  addGoal: () => { calls.add++; return { text: "x" }; },
  pause: () => {},
  resume: () => {},
  status: () => ({ goal: null, jobs: {}, paused: {}, pace: {} }),
};

// --- isPhoneHost / phoneHostList unit checks ---
for (const good of [TS, TS2, "a-b.c-d.tail.ts.net", "x.ts.net"]) assert.equal(isPhoneHost(good), true, `${good} is a phone host`);
for (const bad of ["evil.com", "x.ts.net.evil.com", `${TS}.evil.com`, "*.ts.net", "ts.net", `${TS}:443`, "a..ts.net", "-a.ts.net", "a-.ts.net", "", "  "]) {
  assert.equal(isPhoneHost(bad), false, `${JSON.stringify(bad)} is not a phone host`);
}
assert.deepEqual(phoneHostList({ constancePhoneHosts: [TS, "EVIL.com", TS] }, undefined), [TS], "settings list filtered and deduped");
assert.deepEqual(phoneHostList({ constancePhoneHosts: [TS] }, `${TS2}, evil.com`), [TS2], "env var overrides the setting, bad entries dropped");
assert.deepEqual(phoneHostList({}, "  "), [], "blank env falls back to (empty) settings");
assert.deepEqual(phoneHostList({ constancePhoneHosts: "junk" }, undefined), [], "non-array setting ignored");

// --- server with constancePhoneHosts in settings ---
const srv = startPhone({ stateDir, settings: { constancePhone: true, constancePhoneHosts: [TS] }, port: 0, deps });
await srv.ready;
const port = srv.port;
const token = readToken(stateDir);

// The listed tailnet name is accepted, with or without the bound port; the
// bootstrap page loads under it too.
assert.equal((await req(port, { path: "/api/status", token, headers: { Host: TS } })).status, 200, "listed ts.net host -> 200");
assert.equal((await req(port, { path: "/", headers: { Host: TS } })).status, 200, "page loads under the tailnet name");
assert.equal((await req(port, { path: "/api/status", token, headers: { Host: `${TS}:${port}` } })).status, 200, "listed host with the server port -> 200");

// Everything else stays refused.
assert.equal((await req(port, { path: "/api/status", token, headers: { Host: `${TS}:1` } })).status, 403, "listed host, wrong port -> 403");
assert.equal((await req(port, { path: "/api/status", token, headers: { Host: "x.ts.net.evil.com" } })).status, 403, "rebinding suffix -> 403");
assert.equal((await req(port, { path: "/api/status", token, headers: { Host: `${TS}.evil.com` } })).status, 403, "ts.net.evil.com -> 403");
assert.equal((await req(port, { path: "/api/status", token, headers: { Host: "evil.com" } })).status, 403, "other domain -> 403");
assert.equal((await req(port, { path: "/api/status", token, headers: { Host: "*.ts.net" } })).status, 403, "wildcard -> 403");
assert.equal((await req(port, { path: "/api/status", token, headers: { Host: TS2 } })).status, 403, "unlisted ts.net host -> 403");
{
  // Node's HTTP parser itself refuses a hostless HTTP/1.1 request (400)
  // before the handler runs; either way it must never get a 2xx.
  const noHost = await req(port, { path: "/api/status", token, noHost: true });
  assert.ok(noHost.status === 400 || noHost.status === 403, `missing Host refused (got ${noHost.status})`);
}

// Ordinary loopback behaviour is unchanged.
assert.equal((await req(port, { path: "/api/status", token })).status, 200, "default loopback Host still works");
assert.equal((await req(port, { path: "/api/status", token, headers: { Host: `localhost:${port}` } })).status, 200, "localhost:port still works");
assert.equal((await req(port, { path: "/api/status", token, headers: { Host: "evil.example.com" } })).status, 403, "foreign host still refused");

// --- no folder and an empty queue: a readable 'pick a folder' error ---
{
  const page = await req(port, { path: "/", headers: { Host: TS } });
  assert.match(page.text, /j\.error/, "the page surfaces the server's error text");
  const r = await req(port, { method: "POST", path: "/api/goal", token, headers: { Host: TS }, body: { text: "do a thing" } });
  assert.equal(r.status, 400, "goal with no folder -> 400");
  assert.equal(r.json && r.json.error, "pick a folder", "clear JSON error, not bare 'bad request'");
  assert.equal(calls.add, 0, "addGoal never ran");
}
srv.close();

// --- CONSTANCE_PHONE_HOSTS overrides the setting, read once at startup ---
{
  process.env.CONSTANCE_PHONE_HOSTS = `${TS2}, not a host, *.ts.net`;
  const srv2 = startPhone({ stateDir, settings: { constancePhone: true, constancePhoneHosts: [TS] }, port: 0, deps });
  await srv2.ready;
  const t2 = readToken(stateDir);
  assert.equal((await req(srv2.port, { path: "/api/status", token: t2, headers: { Host: TS2 } })).status, 200, "env-listed host accepted");
  assert.equal((await req(srv2.port, { path: "/api/status", token: t2, headers: { Host: TS } })).status, 403, "settings host ignored while env is set");
  assert.equal((await req(srv2.port, { path: "/api/status", token: t2, headers: { Host: "not a host" } })).status, 403, "invalid env entry refused");
  srv2.close();
  delete process.env.CONSTANCE_PHONE_HOSTS;
}

// --- no hosts configured: the tailnet name stays refused ---
{
  const srv3 = startPhone({ stateDir, settings: { constancePhone: true }, port: 0, deps });
  await srv3.ready;
  const t3 = readToken(stateDir);
  assert.equal((await req(srv3.port, { path: "/api/status", token: t3, headers: { Host: TS } })).status, 403, "ts.net host refused without the setting");
  assert.equal((await req(srv3.port, { path: "/api/status", token: t3 })).status, 200, "loopback still fine");
  srv3.close();
}

// --- settings-set.mjs: constancePhoneHosts accepts valid, rejects bad ---
const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "settings-set.mjs");
const run = (...a) => spawnSync(process.execPath, [script, ...a], { env: { ...process.env, HOME: fakeHome, XDG_STATE_HOME: fakeState }, encoding: "utf8" });

assert.deepEqual(applyPhoneHosts({}, `${TS}, ${TS2}`), { constancePhoneHosts: [TS, TS2] }, "comma list saved");
assert.deepEqual(applyPhoneHosts({ resetSound: true }, ` ${TS.toUpperCase()} ,${TS}`), { resetSound: true, constancePhoneHosts: [TS] }, "case folded, dupes dropped, other keys kept");
assert.deepEqual(applyPhoneHosts({ constancePhoneHosts: [TS], resetSound: true }, ""), { resetSound: true }, "empty clears the key");
for (const bad of ["evil.com", `${TS}:443`, "*.ts.net", "x.ts.net.evil.com", "ts.net", "a b.ts.net"]) {
  assert.throws(() => applyPhoneHosts({}, bad), /constancePhoneHosts/, `rejects ${JSON.stringify(bad)}`);
}

const settingsFile = path.join(fakeState, "omarchy", "agent-usage-tabs", "settings.json");
assert.equal(run("constancePhoneHosts", TS).status, 0, "CLI accepts a valid host");
assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, "utf8")).constancePhoneHosts, [TS], "CLI wrote the array");
const before = fs.readFileSync(settingsFile);
for (const bad of ["evil.com", `${TS}:443`, "*.ts.net"]) {
  assert.notEqual(run("constancePhoneHosts", bad).status, 0, `CLI rejects ${JSON.stringify(bad)}`);
}
assert.deepEqual(fs.readFileSync(settingsFile), before, "rejected calls leave settings.json unchanged");
assert.equal(run("constancePhoneHosts", "").status, 0, "CLI empty clears");
assert.equal(JSON.parse(fs.readFileSync(settingsFile, "utf8")).constancePhoneHosts, undefined, "key deleted");

fs.rmSync(fakeHome, { recursive: true, force: true });
fs.rmSync(fakeState, { recursive: true, force: true });
console.log("constance-phone.hosts.test.mjs ok");
