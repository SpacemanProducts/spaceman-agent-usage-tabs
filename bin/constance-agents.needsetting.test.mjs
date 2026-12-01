// needsSetting: judge() flags an installed, signed-in agent whose only blocker
// is a settings switch — { why, setting, label } — so the panel can show it
// outside the collapsed "can't use" list with the exact switch name, instead
// of hiding an agent the owner could fix in one click. Ordinary skip reasons
// (not installed, at a limit, sign-in needed, a sandbox refusal that isn't the
// keyring opt-in) never carry the flag.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { judge, judgeAll } from "./constance-agents.mjs";
import { sandboxProblem } from "./constance-sandbox.mjs";

const now = Date.UTC(2026, 10, 30, 12);
const at = { now, generatedAt: now - 60e3 };
const ag = (id, extra = {}) => ({ id, name: id, installed: true, signedIn: true, limits: [{ title: "Weekly", percent: 0.2 }], ...extra });
const noSetting = (r) => assert.equal(r.needsSetting ?? null, null);
// The exact SANDBOX ACCESS switch labels in PanelSettings.qml, spelled out here
// (not imported) so a drift between the code and the panel fails this test.
const SWITCHES = {
  copilot: { safer: "Copilot: pass only its own login into the sandbox", keyring: "Copilot may use the desktop keyring" },
  cursor: { safer: "Cursor: pass only its own login into the sandbox", keyring: "Cursor may use the desktop keyring" },
  antigravity: { safer: "Antigravity: pass only its own login into the sandbox", keyring: "Antigravity may use the desktop keyring" },
};

// ---- Claude as a worker is one settings switch away (constanceClaudeWorker).
{
  const r = judge(ag("claude"), at);
  assert.equal(r.available, false);
  assert.equal(r.needsSetting?.setting, "constanceClaudeWorker");
  assert.ok(typeof r.needsSetting?.why === "string" && r.needsSetting.why.length > 0, "a plain why comes with it");
  // Opted in, claude is judged like any other agent: available, no flag.
  const on = judge(ag("claude"), { ...at, claudeWorker: true });
  assert.equal(on.available, true);
  noSetting(on);
}

// ---- Keyring agents (copilot/cursor/antigravity): the desktop-keyring opt-in
// is constanceKeyringAgents. The sandbox callback is the real sandboxProblem,
// so the flagged reason is the one the panel actually sees.
{
  for (const id of ["copilot", "cursor", "antigravity"]) {
    const sw = SWITCHES[id];
    const r = judge(ag(id), { ...at, sandbox: (x) => sandboxProblem(x, []), keyringAgents: [] });
    assert.equal(r.available, false, `${id} can't run sandboxed without the opt-in`);
    assert.match(r.reason, /its login is in the desktop keyring, which the sandbox keeps closed/);
    assert.ok(r.reason.includes(`"${sw.safer}"`), `${id} reason names the safer switch verbatim`);
    assert.ok(r.reason.includes(`"${sw.keyring}"`), `${id} reason names the keyring switch verbatim`);
    assert.match(r.reason, /Settings > Sandbox access/);
    assert.equal(r.needsSetting?.setting, "constanceKeyringAgents", `${id} names the opt-in setting`);
    assert.equal(r.needsSetting?.label, sw.safer, `${id} label is the exact safer switch`);
    assert.equal(r.needsSetting?.why, "its login lives in the desktop keyring, which the sandbox keeps closed");
  }
  // judgeAll carries the flag through too (keyringAgents/pauses passed
  // explicitly so nothing reads the real home).
  const list = judgeAll({ generatedAt: now - 60e3, agents: [ag("copilot"), ag("grok")] }, now,
    { sandbox: (x) => sandboxProblem(x, []), keyringAgents: [], keyringLogin: {}, pauses: {} });
  assert.equal(list.find((a) => a.id === "copilot")?.needsSetting?.setting, "constanceKeyringAgents");
  assert.equal(list.find((a) => a.id === "copilot")?.needsSetting?.label, SWITCHES.copilot.safer);
  noSetting(list.find((a) => a.id === "grok"));
}

// ---- Ordinary skips never get needsSetting.
{
  noSetting(judge(ag("grok", { installed: false }), at));            // not installed
  noSetting(judge(ag("grok", { limits: [{ percent: 0.95 }] }), at)); // at a limit -> WAITING, not a setting
  noSetting(judge(ag("kimi"), at));                                  // no headless launch known
  noSetting(judge(ag("grok", { signedIn: false }), at));             // sign-in needed
  noSetting(judge(ag("grok"), { ...at, sandbox: () => "no bwrap" }));// a sandbox refusal that isn't the keyring opt-in
  noSetting(judge(ag("grok"), at));                                  // available
  // A keyring agent already in constanceKeyringAgents has no opt-in problem
  // left (whatever sandboxProblem then says — "" or a missing proxy — is not
  // a settings fix judge() should flag).
  noSetting(judge(ag("copilot"), { ...at, sandbox: (x) => sandboxProblem(x, ["copilot"]), keyringAgents: ["copilot"] }));
  // Signed out, copilot still reports the keyring reason first — but it needs
  // a sign-in too, so it is not "one setting away" and stays unflagged.
  const out = judge(ag("copilot", { signedIn: false }), { ...at, sandbox: (x) => sandboxProblem(x, []), keyringAgents: [] });
  assert.match(out.reason, /keyring/);
  noSetting(out);
}

// ---- The flag reaches the panel through the real commands: `status` (whose
// agents[] is judged()'s output) and `agents`, in a fake home — never the real
// one, and no keyring is ever read (the opt-in is absent, so none is needed).
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "constance-needssetting-"));
  try {
    const state = path.join(root, "state");
    const tabs = path.join(state, "omarchy/agent-usage-tabs");
    fs.mkdirSync(path.join(tabs, "constance"), { recursive: true });
    fs.mkdirSync(path.join(root, "home"), { recursive: true });
    fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
      { id: "claude", name: "Claude", installed: true, signedIn: true, limits: [{ title: "Weekly", percent: 0.1 }] },
      { id: "copilot", name: "Copilot", installed: true, signedIn: true, limits: [{ title: "Weekly", percent: 0.2 }] },
      { id: "grok", name: "Grok", installed: true, signedIn: true, limits: [{ title: "Weekly", percent: 0.95 }] },
      { id: "cursor", name: "Cursor", installed: false, signedIn: true, limits: [] },
    ] }));
    fs.writeFileSync(path.join(tabs, "settings.json"), "{}");
    const env = { ...process.env, HOME: path.join(root, "home"), XDG_STATE_HOME: state,
      XDG_DATA_HOME: path.join(root, "home", ".local", "share"), CONSTANCE_NO_NOTIFY: "1" };
    const CLI = new URL("./constance.mjs", import.meta.url).pathname;

    const st = spawnSync("node", [CLI, "status"], { env, encoding: "utf8", timeout: 120e3 });
    assert.equal(st.status, 0, "status exits clean: " + st.stderr);
    const byId = Object.fromEntries(JSON.parse(st.stdout).agents.map((a) => [a.id, a]));
    assert.equal(byId.copilot?.needsSetting?.setting, "constanceKeyringAgents", "the panel's agents carry the flag");
    assert.equal(byId.copilot?.needsSetting?.label, SWITCHES.copilot.safer, "and the exact switch label");
    assert.equal(byId.claude?.needsSetting?.setting, "constanceClaudeWorker");
    noSetting(byId.grok);      // blocked by a limit, not a setting
    noSetting(byId.cursor);    // not installed

    const ag = spawnSync("node", [CLI, "agents"], { env, encoding: "utf8", timeout: 120e3 });
    assert.equal(ag.status, 0, "agents exits clean: " + ag.stderr);
    assert.match(ag.stdout, /copilot/, "the agents command still lists it");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

console.log("constance-agents.needsetting: tests passed");
