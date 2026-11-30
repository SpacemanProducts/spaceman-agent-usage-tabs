// Google picks which quota pools to answer with from the client's name: only a
// versioned "antigravity/cli/<version>" gets the Gemini pool, plain "antigravity"
// gets Claude/GPT alone. The stub endpoint below behaves that way.
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "agy.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-ua-"));
const agyDir = path.join(tmp, "agy-home");
fs.mkdirSync(agyDir, { recursive: true });
fs.writeFileSync(path.join(agyDir, "antigravity-oauth-token"),
  JSON.stringify({ token: { access_token: "tok", expiry: "2099-01-01T00:00:00Z" } }));
const stub = path.join(tmp, "fetch-stub.mjs");
fs.writeFileSync(stub, `
globalThis.fetch = async (url, opts) => {
  const v = /^antigravity\\/cli\\/(\\d+)\\.(\\d+)\\.(\\d+)/.exec(opts.headers["User-Agent"] || "");
  const current = !!v && (Number(v[1]) > 1 || (v[1] === "1" && Number(v[2]) >= 4));
  const pool = (displayName, id) => ({ displayName, buckets: [{ bucketId: id, window: "weekly", remainingFraction: 0.75, resetTime: "2099-01-01T00:00:00Z" }] });
  const groups = [pool("Claude and GPT models", "3p-weekly")];
  if (current) groups.unshift(pool("Gemini Models", "gemini-weekly"));
  return new Response(JSON.stringify(String(url).includes("retrieveUserQuotaSummary") ? { groups } : {}), { status: 200 });
};
`);
const r = spawnSync(process.execPath, ["--import", pathToFileURL(stub).href, script], {
  encoding: "utf8", timeout: 30000,
  env: { ...process.env, HOME: path.join(tmp, "nohome"), AGY_DIR: agyDir, XDG_STATE_HOME: path.join(tmp, "xdg"), PATH: "/nonexistent" },
});
assert.equal(r.status, 0, r.stderr);
const j = JSON.parse(r.stdout);
assert.deepEqual(j.limits.map((l) => l.title), ["Gemini Weekly", "Claude/GPT Weekly"]);
assert.equal(j.status, "");
fs.rmSync(tmp, { recursive: true, force: true });
console.log("agy-useragent: all tests passed");
