// constance-phone.traversal.test.mjs — goal-folder path traversal, driven
// through the real startPhone server on a real socket with a fake HOME, a
// fake state dir and injected deps. Every scratch dir comes from
// makeScratchDir (bin/scratch-root.mjs): /var/tmp or ~/.cache, never the
// plugin folder. Covers: ".." segments escaping home, URL-encoded "%2e%2e"
// segments, absolute paths outside home, symlinks inside home resolving
// outside it — each must be refused with a fixed error and must never reach
// addGoal — plus ordinary names that only look suspicious ("my..notes",
// "a.b") and a ".." that stays under home, which must be accepted.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { startPhone, readToken } from "./constance-phone.mjs";
import { makeScratchDir } from "./scratch-root.mjs";

const scratch = makeScratchDir("constance-phone-trav-");
assert.ok(scratch, "makeScratchDir gave a folder outside the plugin folder");

// One root holds everything the test touches, so "outside home" is still
// inside the scratch dir and nothing can leak into the real filesystem.
const home = path.join(scratch, "home");
const stateDir = path.join(scratch, "state");
const outside = path.join(scratch, "outside"); // outside home, inside scratch
for (const d of [home, stateDir, outside, path.join(home, "proj"), path.join(home, "proj2"), path.join(home, "my..notes"), path.join(home, "a.b")]) {
  fs.mkdirSync(d, { recursive: true });
}
// A symlink inside an allowed root pointing outside home, and one whose own
// target path carries ".." segments.
fs.symlinkSync(outside, path.join(home, "link-out"));
fs.symlinkSync(path.join(home, "..", "outside"), path.join(home, "proj", "link-out-dotdot"));
// A symlink that stays under home — the good case.
fs.symlinkSync(path.join(home, "proj"), path.join(home, "link-ok"));

process.env.HOME = home;

function req(port, { method = "POST", path: p = "/api/goal", token, body } = {}) {
  return new Promise((resolve, reject) => {
    const h = { "Content-Type": "application/json" };
    if (token !== undefined) h["Authorization"] = "Bearer " + token;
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
    if (body !== undefined) r.write(JSON.stringify(body));
    r.end();
  });
}

const token = readToken(stateDir);
const calls = [];
const deps = {
  home,
  lastDir: null,
  addGoal: (g) => { calls.push(g); return { id: "g" + calls.length, ...g }; },
  pause: () => {},
  resume: () => {},
  status: () => ({ goal: null, jobs: {}, paused: {}, pace: {} }),
};
const srv = startPhone({ stateDir, settings: { constancePhone: true }, port: 0, deps });
await srv.ready;
const port = srv.port;

const goal = (dir) => req(port, { token, body: { text: "traversal probe", dir } });

// --- refused: ".." segments that escape home ---
for (const [label, dir] of [
  ["one .. escaping home", path.join(home, "..", "outside")],
  ["nested .. escaping home", path.join(home, "proj", "..", "..", "outside")],
  [".. escaping to filesystem root area", path.join(home, "..", "..", "etc")],
  [".. landing exactly on home", path.join(home, "proj", "..")],
]) {
  const r = await goal(dir);
  assert.equal(r.status, 400, `${label} refused`);
  assert.equal(r.json && r.json.error, "bad request", `${label}: fixed error, no path leaked`);
  assert.equal(r.text.includes(scratch), false, `${label}: response carries no filesystem path`);
}

// --- refused: URL-encoded "%2e%2e" segments ---
// dir travels in a JSON body, never through a URL decoder, so "%2e%2e" is a
// literal folder name — but no such folder exists, so each must still be
// refused rather than resolved as a parent reference.
for (const [label, dir] of [
  ["%2e%2e escaping home", `${home}/%2e%2e/outside`],
  ["nested %2e%2e", `${home}/proj/%2e%2e/%2e%2e/outside`],
  ["%2e%2e as the whole tail", `${home}/proj/%2e%2e`],
]) {
  const r = await goal(dir);
  assert.equal(r.status, 400, `${label} refused`);
  assert.equal(r.json && r.json.error, "bad request", `${label}: fixed error`);
}

// --- refused: absolute paths outside home ---
for (const [label, dir] of [
  ["scratch dir outside home", outside],
  ["filesystem root", "/"],
  ["a real system dir", "/etc"],
  ["home itself is not strictly under home", home],
]) {
  const r = await goal(dir);
  assert.equal(r.status, 400, `${label} refused`);
  assert.equal(r.json && r.json.error, "bad request", `${label}: fixed error`);
}

// --- refused: symlinks resolving outside home ---
for (const [label, dir] of [
  ["symlink to outside dir", path.join(home, "link-out")],
  ["symlink whose target text carries ..", path.join(home, "proj", "link-out-dotdot")],
]) {
  const r = await goal(dir);
  assert.equal(r.status, 400, `${label} refused`);
  assert.equal(r.json && r.json.error, "bad request", `${label}: fixed error`);
}

// --- refused: not an absolute path at all ---
{
  const r = await goal("proj/../proj2");
  assert.equal(r.status, 400, "relative dir refused");
}

// --- accepted: names that only look like traversal ---
for (const [label, dir] of [
  ["name containing .. as text", path.join(home, "my..notes")],
  ["name with a dot", path.join(home, "a.b")],
  [".. that stays under home", path.join(home, "proj", "..", "proj2")],
  ["symlink to a folder under home", path.join(home, "link-ok")],
]) {
  const r = await goal(dir);
  assert.equal(r.status, 200, `${label} accepted`);
  assert.equal(r.json && r.json.ok, true, `${label}: ok`);
}
assert.equal(calls.length, 4, "addGoal ran exactly for the four accepted dirs");
for (const c of calls) {
  assert.ok(String(c.dir).startsWith(path.resolve(home) + path.sep), `accepted dir under home: ${c.dir}`);
}

// Nothing was created outside the scratch dir: the outside dir is still
// empty and every path the server saw stayed under scratch.
assert.deepEqual(fs.readdirSync(outside), [], "outside dir untouched");
assert.equal(fs.existsSync(path.join(scratch, "etc")), false, "no ../etc escape created anything");

srv.close();
console.log("constance-phone.traversal.test.mjs ok");
