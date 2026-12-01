// The lead's prompts must point at `C status --brief` (the slim read,
// constance-statusview.statusBrief), never bare `C status` — the full payload
// is ~1 MB on a busy goal. Builds the REAL role prompt (constance-driverloop's
// exported ROLE) and a REAL rendered handoff (constance-handoff.renderHandoff,
// with enough goal lines and open items to emit both "… more" hints) and
// asserts both mention `C status --brief` and no bare `C status` suggestion.
// Without the --brief wording the asserts on "`C status`" fail.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Scratch root first, then set HOME/XDG_STATE_HOME before importing:
// constance-ctx.mjs fixes its store dir and settings path at import time.
let root = "";
for (const base of ["/var/tmp", os.tmpdir()]) {
  try { root = fs.mkdtempSync(path.join(base, "constance-brief-prompt-")); break; } catch {}
}
assert.ok(root, "scratch root");
const home = path.join(root, "home"), state = path.join(root, "state");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(state, { recursive: true });
process.env.HOME = home;
process.env.XDG_STATE_HOME = state;
process.env.XDG_DATA_HOME = path.join(home, ".local", "share");

const { ROLE } = await import("./constance-driverloop.mjs");
const { renderHandoff } = await import("./constance-handoff.mjs");

try {
  // ---- the role prompt (every step's system prompt / folded-in role)
  const role = ROLE("/proj");
  assert.match(role, /C status --brief/, "role prompt suggests `C status --brief`");
  assert.ok(!role.includes("`C status`"), "role prompt still suggests bare `C status`");

  // ---- the rendered handoff (both "… more" hints carry the command)
  const items = Array.from({ length: 35 }, (_, i) => ({ n: i + 1, text: `open item ${i + 1}`, state: "todo" }));
  const goal = {
    id: "g1", status: "running", startedAt: Date.now(),
    text: Array.from({ length: 25 }, (_, i) => `goal line ${i + 1}`).join("\n"),
  };
  const handoff = renderHandoff({ goal, jobs: [], items });
  assert.ok(handoff.includes("more goal lines"), "fixture emits the goal-lines hint");
  assert.ok(handoff.includes("more open items"), "fixture emits the open-items hint");
  assert.match(handoff, /C status --brief/, "handoff suggests `C status --brief`");
  assert.ok(!handoff.includes("`C status`"), "handoff still suggests bare `C status`");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("constance-brief-prompt.test.mjs: ok");
