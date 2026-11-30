// Tests for the keyring-login handoff in bin/constance-sandbox.mjs:
//  - login env vars reach the agent ONLY through the spawn env (bwrap passes
//    its environment through; there is no --setenv and no --clearenv), so no
//    secret substring ever appears in any argv/cmd string the launch builds.
//  - login.files entries may be { path, dest }: the file (a plain file inside
//    the job tmp) is bound read-only at dest — "$HOME/..." expanded against
//    the sandbox home — while plain string entries keep the /tmp/<name>
//    behaviour. Bad dests (outside home, "..", covering a protected path) and
//    bad entries are refused.
// Uses a fake HOME under mktemp and an env with no XDG_STATE_HOME; the real
// home, keyring and state dir are never touched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { sandboxArgs, sandboxLaunch, bwrapWorks } from "./constance-sandbox.mjs";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "constance-login-"));
const home = path.join(base, "home");
const proj = path.join(home, "Projects", "app");
const tmp = path.join(base, "jobtmp");
fs.mkdirSync(proj, { recursive: true });
fs.mkdirSync(tmp, { recursive: true });
// Deliberately minimal: no XDG_* at all, so nothing state-dir-ish can leak in.
const env = { HOME: home, PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8" };

const SECRET = "s3cr3t-login-value-9f8e7d6c";
const tokenFile = path.join(tmp, "antigravity-oauth-token");
fs.writeFileSync(tokenFile, `${SECRET}\n`, { mode: 0o600 });
const tokenReal = fs.realpathSync(tokenFile); // the argv binds the resolved path
const DEST = "$HOME/.gemini/antigravity-cli/antigravity-oauth-token";
const destReal = path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token");

// Every --ro-bind triple in an argv, as [src, dst] pairs.
const roBinds = (a) => {
  const out = [];
  for (let k = 0; k < a.length; k++) if (a[k] === "--ro-bind") out.push([a[k + 1], a[k + 2]]);
  return out;
};
const bindTo = (a, src) => roBinds(a).find(([s]) => s === src);

const login = {
  env: { ANTIGRAVITY_TOKEN: SECRET },
  files: [{ path: tokenFile, dest: DEST }],
};

// ---- argv shape: the secret is nowhere, the bind and env var are. ----------
{
  const a = sandboxArgs({ agent: "antigravity", dir: proj, tmp, env, login });
  const flat = a.join(" ");
  assert.ok(!flat.includes(SECRET), "no secret substring in the bwrap argv");
  assert.ok(!a.includes("--setenv") && !a.includes("--clearenv"), "no setenv/clearenv flags");
  assert.deepEqual(bindTo(a, tokenReal), [tokenReal, destReal],
    `dest bind ${tokenFile} -> ${destReal} present: ${flat}`);
  assert.ok(!roBinds(a).some(([, d]) => d === "/tmp/antigravity-oauth-token"),
    "a dest entry does not also land at /tmp/<name>");
}

// ---- launch shape: same guarantee on the full cmd, env carries the var. ----
if (!bwrapWorks()) {
  console.log("constance-sandbox.login: bwrap can't run here — launch-shape tests skipped");
} else {
  // For real: inside the box the env var is set, the file sits at dest with
  // the secret, and the mount is read-only. The "agent" is a probe shell.
  const inner = [
    `cat '${destReal}'`,
    `echo "tok=$ANTIGRAVITY_TOKEN"`,
    `if echo x >> '${destReal}' 2>/dev/null; then echo "dest-writable"; else echo "dest-readonly"; fi`,
  ].join("; ");
  const box = sandboxLaunch(["sh", "-c", inner], { agent: "antigravity", dir: proj, tmp, env, login });
  const flat = box.cmd.join(" ");
  assert.ok(!flat.includes(SECRET), "no secret substring anywhere in cmd");
  assert.ok(!flat.includes("--setenv"), "the wrapper no longer expands env into --setenv");
  assert.equal(box.cmd[2], '"$@"; exit $?', "a login launch uses the plain wrapper, not a setenv one");
  assert.equal(box.env.ANTIGRAVITY_TOKEN, SECRET, "the secret rides the spawn env");
  assert.deepEqual(bindTo(box.cmd, tokenReal), [tokenReal, destReal], "the dest bind is in the launch argv");

  const r = spawnSync(box.cmd[0], box.cmd.slice(1), { env: box.env, encoding: "utf8", timeout: 30e3 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(SECRET), "the token file content is visible at dest inside");
  assert.match(r.stdout, /tok=s3cr3t-login-value/, "the env var is set inside the sandbox");
  assert.match(r.stdout, /dest-readonly/, "the dest bind is read-only inside");
}

// ---- plain string file entries keep today's /tmp/<name> behaviour. ---------
{
  const a = sandboxArgs({ agent: "antigravity", dir: proj, tmp, env,
    login: { env: {}, files: [tokenFile] } });
  assert.deepEqual(bindTo(a, tokenReal), [tokenReal, "/tmp/antigravity-oauth-token"],
    "a bare path still binds at /tmp/<name>");
  // { path } with no dest is the same.
  const a2 = sandboxArgs({ agent: "antigravity", dir: proj, tmp, env,
    login: { env: {}, files: [{ path: tokenFile }] } });
  assert.deepEqual(bindTo(a2, tokenReal), [tokenReal, "/tmp/antigravity-oauth-token"],
    "{ path } without dest keeps /tmp/<name>");
}

// A literal absolute dest under home works too (no $HOME prefix needed).
{
  const a = sandboxArgs({ agent: "antigravity", dir: proj, tmp, env,
    login: { env: {}, files: [{ path: tokenFile, dest: destReal }] } });
  assert.deepEqual(bindTo(a, tokenReal), [tokenReal, destReal], "absolute dest under home binds");
}

// ---- refusals --------------------------------------------------------------
const badLogin = (files) => () => sandboxArgs({ agent: "antigravity", dir: proj, tmp, env, login: { env: {}, files } });
for (const [name, dest] of [
  ["outside home", "/etc/antigravity-token"],
  ["outside home via tmp", "/tmp/antigravity-oauth-token"],
  ["relative", ".gemini/antigravity-oauth-token"],
  ["dotdot", "$HOME/.gemini/../escape"],
  ["dotdot absolute", `${home}/Projects/../escape`],
  ["home itself", "$HOME"],
  ["covers a protected path", "$HOME/Projects"],
  ["inside the project", `${proj}/token`],
]) {
  assert.throws(badLogin([{ path: tokenFile, dest }]), /login file dest|protected|project/,
    `dest ${name} refused`);
}
// A source file outside the job tmp is still refused, dest or not.
const outside = path.join(base, "outside-token");
fs.writeFileSync(outside, "x\n");
assert.throws(badLogin([{ path: outside, dest: DEST }]), /outside the job tmp/);
assert.throws(badLogin([{ path: path.join(tmp, "missing") , dest: DEST }]), /does not exist/);
assert.throws(badLogin([{ path: tmp }]), /not a plain file/); // a directory
// Malformed entries.
for (const bad of [42, [tokenFile], { dest: DEST }, { path: "relative/path", dest: DEST }, { path: tokenFile, dest: 7 }]) {
  assert.throws(badLogin([bad]), /login file/, `malformed entry ${JSON.stringify(bad)} refused`);
}
// login.files must be an array; login itself must be an object.
assert.throws(() => sandboxArgs({ agent: "antigravity", dir: proj, tmp, env, login: { files: tokenFile } }), /login\.files/);
assert.throws(() => sandboxArgs({ agent: "antigravity", dir: proj, tmp, env, login: [tokenFile] }), /login must be/);
// Env names still validated; values are strings only.
assert.throws(() => sandboxArgs({ agent: "antigravity", dir: proj, tmp, env, login: { env: { "1BAD": "x" } } }), /not a valid variable name/);
assert.throws(() => sandboxArgs({ agent: "antigravity", dir: proj, tmp, env, login: { env: { OK: 5 } } }), /not a string/);

fs.rmSync(base, { recursive: true, force: true });
console.log("constance-sandbox.login: tests passed");
