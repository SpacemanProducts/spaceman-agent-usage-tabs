// constance-phone.main.test.mjs — drives the real `constance-phone.mjs` CLI as a
// child process against a fake HOME/XDG environment, never the real state:
//   - `serve` with no settings.json exits 1 saying phone control is off;
//   - `token` prints a token and writes it 0600;
//   - `serve` with constancePhone:true binds 127.0.0.1:8765, /api/status is 401
//     without the bearer token and 200 with it.
// The on-path is skipped (with a message) only when port 8765 is already busy.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "constance-phone.mjs");
const PORT = 8765;

// stateDir() (constance-jobs.mjs) is <XDG_STATE_HOME>/omarchy/agent-usage-tabs/
// constance; main() reads settings.json and freshData() reads data.json from the
// parent folder, <...>/agent-usage-tabs — so one fake XDG_STATE_HOME covers all.
function fakeEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-phone-main-"));
  const home = path.join(root, "home");
  const xdg = path.join(root, "xdg");
  const config = path.join(root, "config");
  for (const d of [home, xdg, config]) fs.mkdirSync(d, { recursive: true });
  const stateBase = path.join(xdg, "omarchy", "agent-usage-tabs");
  const env = { ...process.env, HOME: home, XDG_STATE_HOME: xdg, XDG_CONFIG_HOME: config };
  // Constance workers carry CONSTANCE_* markers; the child must not inherit them.
  for (const k of Object.keys(env)) if (k.startsWith("CONSTANCE_")) delete env[k];
  return { root, stateBase, stateDir: path.join(stateBase, "constance"), env };
}

function run(args, env) {
  const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: "utf8", timeout: 120e3 });
  assert.equal(r.error, undefined, `spawn failed: ${r.error}`);
  return r;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- serve with no settings.json: off, exit 1 ---
{
  const f = fakeEnv();
  try {
    const r = run(["serve"], f.env);
    assert.equal(r.status, 1, `expected exit 1, got ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /phone control is off/, "stderr says phone control is off");
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

// --- token: prints a token, file is 0600 ---
{
  const f = fakeEnv();
  try {
    const r = run(["token"], f.env);
    assert.equal(r.status, 0, `token failed: ${r.stderr}`);
    const token = r.stdout.trim();
    assert.ok(token.length > 0, "a token was printed");
    const file = path.join(f.stateDir, "phone-token");
    assert.equal(fs.readFileSync(file, "utf8").trim(), token, "token file holds the printed token");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, "the token file is 0600");
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

// --- serve with constancePhone:true on 127.0.0.1:8765 ---
function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.once("listening", () => s.close(() => resolve(true)));
    s.listen(port, "127.0.0.1");
  });
}

if (!(await portFree(PORT))) {
  console.log(`constance-phone.main.test.mjs: port ${PORT} is busy, skipping the on-path`);
} else {
  const f = fakeEnv();
  const child = spawn(process.execPath, [CLI, "serve"], { env: f.env });
  let out = "", err = "";
  child.stdout.on("data", (c) => { out += c; });
  child.stderr.on("data", (c) => { err += c; });
  try {
    fs.mkdirSync(f.stateBase, { recursive: true });
    fs.writeFileSync(path.join(f.stateBase, "settings.json"), JSON.stringify({ constancePhone: true }));
    // A fresh data.json keeps freshData() from spawning the collector mid-test.
    fs.writeFileSync(path.join(f.stateBase, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [] }));

    const deadline = Date.now() + 60e3;
    while (!out.includes("phone control on") && Date.now() < deadline && child.exitCode === null) await sleep(50);
    assert.ok(out.includes(`phone control on 127.0.0.1:${PORT}`), `server did not start: ${out}\n${err}`);

    const token = fs.readFileSync(path.join(f.stateDir, "phone-token"), "utf8").trim();
    const noAuth = await fetch(`http://127.0.0.1:${PORT}/api/status`);
    assert.equal(noAuth.status, 401, "GET /api/status without the token is 401");
    const withAuth = await fetch(`http://127.0.0.1:${PORT}/api/status`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(withAuth.status, 200, "GET /api/status with the bearer token is 200");
  } finally {
    child.kill("SIGTERM");
    await Promise.race([new Promise((r) => child.once("exit", r)), sleep(5000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

console.log("constance-phone.main.test.mjs ok");
