import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveLevel, validateEntry, describe, MAX_HOST_MS } from "./constance-levels.mjs";

const now = Date.UTC(2026, 10, 28, 12);
const H = 3600e3;
// A fake home and project in the temp dir: the tests must never see (or touch)
// the real home folder, and HOME is pointed there too so os.homedir() agrees.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "constance-levels-home-"));
const project = fs.mkdtempSync(path.join(os.tmpdir(), "constance-levels-proj-"));
process.env.HOME = home;
const opts = { home };
const R = (settings, agent = "devin", proj = project) => resolveLevel(settings, agent, proj, now, opts);
const lvl = (settings, agent, proj) => R(settings, agent, proj).level;

assert.equal(MAX_HOST_MS, 86400000, "a host level may last at most 24 h");

// No settings at all: the standard sandbox.
assert.equal(lvl(undefined), "strict");
assert.equal(lvl({}), "strict");
assert.equal(lvl({ constanceSandboxLevels: [] }), "strict");
assert.equal(lvl(null), "strict");
assert.match(R({}).why, /no sandbox level set/, "strict says why");

// Extended: named read-only paths plus network.
const ext = {
  agent: "devin", project: "*", level: "extended",
  extraRead: ["/opt/x/"], network: true,
};
const got = R({ constanceSandboxLevels: [ext] });
assert.equal(got.level, "extended");
assert.deepEqual(got.extraRead, ["/opt/x"], "extraRead paths are resolved");
assert.equal(got.network, true);
assert.equal(got.banner, false);
assert.equal(got.expiresAt, null);

// An extended entry without network stays offline.
const extNoNet = R({ constanceSandboxLevels: [{ agent: "devin", project: "*", level: "extended" }] });
assert.equal(extNoNet.level, "extended");
assert.equal(extNoNet.network, false);
assert.deepEqual(extNoNet.extraRead, []);

// Every unsafe extraRead is refused and the level falls back to strict.
const badReads = [
  "/",                                    // the root itself
  home,                                   // the home folder
  path.join(home, "sub"),                 // inside the home folder
  path.dirname(home),                     // a folder containing the home folder
  "rel/path",                             // not absolute
];
for (const bad of badReads) {
  const e = { agent: "devin", project: "*", level: "extended", extraRead: [bad] };
  assert.ok(validateEntry(e, now, opts).length > 0, `extraRead ${bad} must be rejected`);
  assert.equal(lvl({ constanceSandboxLevels: [e] }), "strict", `extraRead ${bad} falls back to strict`);
}
// Overlapping the project folder is refused too (the sandbox already covers it,
// writable — a read-only bind would only confuse).
const overlap = { agent: "devin", project, level: "extended", extraRead: [path.join(project, "sub")] };
assert.ok(validateEntry(overlap, now, opts).some((e) => /overlaps the project/.test(e)));
assert.equal(lvl({ constanceSandboxLevels: [overlap] }), "strict");
const contains = { agent: "devin", project, level: "extended", extraRead: [path.dirname(project)] };
assert.equal(lvl({ constanceSandboxLevels: [contains] }), "strict", "a folder containing the project is refused");

// An extended entry whose expiresAt has passed is unusable.
const stale = { agent: "devin", project: "*", level: "extended", expiresAt: now - 1000 };
const staleGot = R({ constanceSandboxLevels: [stale] });
assert.equal(staleGot.level, "strict");
assert.match(staleGot.why, /expired/, "the fallback says the level expired");

// A valid host level: one agent, one folder, expires within 24 h of setAt.
const hostEntry = {
  agent: "devin", project, level: "host",
  setAt: now - 1000, expiresAt: now + H,
};
const hostGot = R({ constanceSandboxLevels: [hostEntry] });
assert.equal(hostGot.level, "host");
assert.equal(hostGot.banner, true, "host always shows the red banner");
assert.equal(hostGot.network, true);
assert.match(hostGot.why, /host level for devin/);

// Host may never be global or anonymous: "*" or a missing agent/project is refused.
for (const e of [
  { agent: "*", project, level: "host", setAt: now - 1000, expiresAt: now + H },
  { agent: "devin", project: "*", level: "host", setAt: now - 1000, expiresAt: now + H },
]) {
  const g = R({ constanceSandboxLevels: [e] });
  assert.equal(g.level, "strict");
  assert.match(g.why, /a host level must name one agent and one folder/);
}
// A missing agent/project trips the generic field errors first, so resolveLevel's
// `why` (which only surfaces errors[0]) names those; the host-specific error is
// still in the full list.
for (const e of [
  { project, level: "host", setAt: now - 1000, expiresAt: now + H },
  { agent: "devin", level: "host", setAt: now - 1000, expiresAt: now + H },
]) {
  const g = R({ constanceSandboxLevels: [e] });
  assert.equal(g.level, "strict");
  assert.ok(validateEntry(e, now, opts).includes("a host level must name one agent and one folder"));
}

// An expired host level falls back, and the reason says when it expired.
const hostStale = { ...hostEntry, expiresAt: now - 1 };
const hostStaleGot = R({ constanceSandboxLevels: [hostStale] });
assert.equal(hostStaleGot.level, "strict");
assert.match(hostStaleGot.why, /host level expired at/);

// A host level can't be set for more than 24 h, must carry expiresAt, and can't
// cover "/" or the home folder.
const tooLong = { ...hostEntry, setAt: now - 1000, expiresAt: now - 1000 + MAX_HOST_MS + 1 };
assert.equal(lvl({ constanceSandboxLevels: [tooLong] }), "strict", "host over 24 h is refused");
const noExpiry = { agent: "devin", project, level: "host", setAt: now - 1000 };
assert.equal(lvl({ constanceSandboxLevels: [noExpiry] }), "strict", "host without expiresAt is refused");
for (const badProj of ["/", home]) {
  const e = { agent: "devin", project: badProj, level: "host", setAt: now - 1000, expiresAt: now + H };
  assert.equal(lvl({ constanceSandboxLevels: [e] }), "strict", `host on ${badProj} is refused`);
}

// An expired host beside a valid extended: extended wins and `why` keeps the note.
const mixed = R({ constanceSandboxLevels: [hostStale, { agent: "devin", project: "*", level: "extended", extraRead: ["/opt/x"] }] });
assert.equal(mixed.level, "extended");
assert.match(mixed.why, /host level expired at/, "why notes the blocked host level");

// describe(): which promises each level can no longer keep.
const dStrict = describe({ level: "strict" });
assert.deepEqual(dStrict.brokenPromises, []);
assert.ok(
  dStrict.exposes.some((s) => /network: on/.test(s) && /read-only git/.test(s)),
  "strict says the network is on but push is blocked by read-only git data"
);
const dDefault = describe({});
assert.deepEqual(dDefault.brokenPromises, [], "no level means strict");
assert.deepEqual(dDefault.exposes, dStrict.exposes, "no level means strict");
const dExt = describe({ level: "extended", extraRead: ["/opt/x"] });
assert.deepEqual(dExt.brokenPromises, [], "extended without network keeps every promise");
assert.deepEqual(
  dExt.exposes.filter((s) => /read-only access/.test(s)),
  ["read-only access to /opt/x"],
  "each extraRead path is listed one by one"
);
const dNet = describe({ level: "extended", network: true });
assert.deepEqual(dNet.brokenPromises, [], "network is already on in Strict — nothing new is broken");
assert.ok(dNet.exposes.some((s) => /network is already on in Strict/.test(s)));
const dHost = describe({ level: "host" });
assert.deepEqual(dHost.brokenPromises, ["no push", "no spend", "no home writes"]);
assert.equal(dHost.exposes.length, 1);

// validateEntry with no opts still fails closed on the real home folder: with
// HOME pointed at the fake dir, os.homedir() is the fake dir and is refused.
assert.ok(
  validateEntry({ agent: "a", project: "*", level: "extended", extraRead: [path.join(home, "x")] }, now)
    .some((e) => /home folder/.test(e)),
  "no opts still refuses the home folder"
);

// Malformed entries never throw, in validateEntry or resolveLevel.
for (const bad of [null, undefined, 5, "x", ["a"], []]) {
  assert.doesNotThrow(() => validateEntry(bad, now, opts));
}
assert.doesNotThrow(() => R({ constanceSandboxLevels: [null, 5, "x", [], { agent: "devin", project: "*", level: "bogus" }] }));
assert.equal(lvl({ constanceSandboxLevels: [{ agent: "devin", project: "*", level: "bogus" }] }), "strict");

for (const d of [home, project]) fs.rmSync(d, { recursive: true, force: true });
console.log("constance-levels: tests passed");
