// constance-tellowner.mjs: tellOwner(title, body) runs notify-send silently and
// must never throw — a missing or failing notify-send is a quiet no-op.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tellowner-test-"));
const home = path.join(tmp, "home");
const fakeBin = path.join(tmp, "bin");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(fakeBin, { recursive: true });

// Fake notify-send: records its argv (one arg per line) next to itself, unless a
// "fail" marker file sits beside it, in which case it exits 1.
const notify = path.join(fakeBin, "notify-send");
fs.writeFileSync(notify, `#!/bin/sh\nhere="$(dirname "$0")"\nif [ -f "$here/fail" ]; then exit 1; fi\nprintf '%s\\n' "$@" > "$here/args"\n`);
fs.chmodSync(notify, 0o755);

// ENV inside constance-ctx.mjs is a snapshot of process.env taken at import
// time, so HOME and PATH must be faked before the module loads.
process.env.HOME = home;
process.env.PATH = `${fakeBin}:${process.env.PATH || ""}`;
const { tellOwner } = await import("./constance-tellowner.mjs");

// ---- the call reaches notify-send with the quiet Constance arguments.
assert.doesNotThrow(() => tellOwner("T", "B"));
const args = fs.readFileSync(path.join(fakeBin, "args"), "utf8").split("\n").filter(Boolean);
for (const want of ["-a", "Constance", "boolean:suppress-sound:true", "T", "B"])
  assert.ok(args.includes(want), `notify-send argv missing ${want}: ${JSON.stringify(args)}`);

// ---- a failing notify-send is still a quiet no-op.
fs.writeFileSync(path.join(fakeBin, "fail"), "");
assert.doesNotThrow(() => tellOwner("T", "B"));
fs.rmSync(path.join(fakeBin, "fail"));

// ---- no notify-send on PATH at all: tellOwner must not throw (child process,
// because ENV is frozen at import time and this test's PATH has the fake).
const emptyPath = path.join(tmp, "empty-path");
fs.mkdirSync(emptyPath, { recursive: true });
const childHome = path.join(tmp, "child-home");
fs.mkdirSync(childHome, { recursive: true });
const r = spawnSync(process.execPath, ["-e",
  `import(${JSON.stringify(path.join(here, "constance-tellowner.mjs"))}).then((m) => m.tellOwner("T", "B"))`],
  { env: { HOME: childHome, PATH: emptyPath }, encoding: "utf8", timeout: 30000 });
assert.equal(r.status, 0, `tellOwner threw without notify-send: ${r.stderr}`);
assert.equal(r.stderr.trim(), "", `unexpected stderr: ${r.stderr}`);

// ---- tellOwner lives only in constance-tellowner.mjs.
const re = /(?:function\s+tellOwner\b|(?:const|let|var)\s+tellOwner\s*=)/;
for (const f of fs.readdirSync(here).filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs") && f !== "constance-tellowner.mjs"))
  assert.ok(!re.test(fs.readFileSync(path.join(here, f), "utf8")), `${f} defines tellOwner`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log("constance-tellowner: all tests passed");
