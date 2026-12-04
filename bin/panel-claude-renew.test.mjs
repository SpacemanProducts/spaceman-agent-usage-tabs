import assert from "node:assert/strict";
import fs from "node:fs";

const qml = fs.readFileSync(new URL("../PanelAgentDetail.qml", import.meta.url), "utf8");
const start = qml.indexOf("// Claude's last sign-in renewal");
const end = qml.indexOf("// An unsure tab", start);
assert.ok(start >= 0 && end > start, "Claude renewal line exists before the unsure status");

const line = qml.slice(start, end);
assert.ok(line.includes("root.agent.loginRenew"), "Claude renewal line reads agent.loginRenew");
assert.match(line, /root\.agent\.id\s*===\s*"claude"/, "renewal line is limited to Claude");
assert.match(line, /renewal\s*!==\s*null[\s\S]*?renewal\.result[\s\S]*?!==\s*"fresh"/, "missing and fresh renewals are hidden");
assert.match(line, /if\s*\(!renewal\s*\|\|\s*typeof renewal !== "object"\)\s*return ""/, "text binding handles missing renewal data");
assert.match(line, /if\s*\(result === "fresh"\)\s*return ""/, "text binding handles fresh results");

for (const result of ["renewed", "still-expired", "failed", "no-cli", "no-login"]) {
  assert.ok(line.includes(`attemptResult === "${result}"`), `${result} has a renewal message`);
}
assert.ok(line.includes('result === "cooldown"'), "cooldown has a message");
assert.ok(line.includes("renewal.lastAttempt"), "cooldown displays its last attempt when available");
assert.ok(line.includes("return \"Sign-in renewal on cooldown\""), "cooldown without an attempt has a message");

console.log("panel-claude-renew: tests passed");
