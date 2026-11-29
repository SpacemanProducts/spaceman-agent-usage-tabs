// A step prompt past Linux's one-argument limit once killed the driver (spawn E2BIG). Long reports
// are cut in review packets, and a prompt that is still long goes to the lead through a file.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeWorld } from "./constance-testkit.mjs";

const { root, bin, repo, env, run, until, writeData } = makeWorld("constance-bigprompt-");
env.CONSTANCE_WAIT_TICK_MS = "200";
const seen = path.join(root, "seen.txt");
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
{ echo "argbytes=$(printf %s "\${@: -1}" | wc -c)"; echo "stdinbytes=$(wc -c)"; } > "${seen}"
sleep 600
`, { mode: 0o755 });

try {
  writeData(0.1);
  // The goal's words ride verbatim in the first planning prompt: 3 x 60 KB makes it too long for argv.
  const goal = "1. add one\n" + Array.from({ length: 3 }, () => "x".repeat(60_000)).join("\n");
  const file = path.join(repo, "..", "goal.txt"); fs.writeFileSync(file, goal);
  const r = run("start", "--goal", goal.slice(0, 100_000), "--dir", repo);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(await until(() => fs.existsSync(seen) && /stdinbytes=/.test(fs.readFileSync(seen, "utf8")), 60000), "the brain starts");
  const got = Object.fromEntries(fs.readFileSync(seen, "utf8").trim().split("\n").map((l) => l.split("=")));
  assert.ok(Number(got.argbytes) < 200, `the argument stays short (${got.argbytes})`);
  assert.ok(Number(got.stdinbytes) > 100_000, `the prompt arrives on stdin (${got.stdinbytes})`);

  const { reviewPacket, PACKET_MAX } = await import("./constance-driverloop.mjs");
  const p = reviewPacket({ id: 1, goal: "g", dir: repo, task: "t", summary: "y".repeat(200_000), log: "/tmp/log" }, { goal: { id: "g" }, jobs: [] });
  assert.ok(p.summary.length < PACKET_MAX + 200 && p.summary.includes("/tmp/log"), "a long report is cut and says where the rest is");
  console.log("constance-driverloop.bigprompt: ok");
} finally {
  run("stop");
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
