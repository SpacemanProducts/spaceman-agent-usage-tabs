import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
// The header terminal button: bin/agent-here.sh starts the default agent in the folder picked in the panel.
const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, "agent-here.sh"), squad = path.join(here, "squad.sh");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-here-test-"));
const home = path.join(tmp, "home"), bin = path.join(home, ".local/bin"), proj = path.join(tmp, "proj");
fs.mkdirSync(bin, { recursive: true }); fs.mkdirSync(proj);
// A stand-in for omarchy-agent that says how it was started and where.
fs.writeFileSync(path.join(bin, "omarchy-agent"), '#!/bin/bash\necho "agent $* in $PWD"\n', { mode: 0o755 });
const gitEnv = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const env = (e) => ({ PATH: "/usr/bin:/bin", HOME: home, SQUAD_PROJECTS: proj, ...gitEnv, ...e });
const run = (e = {}) => spawnSync("bash", [script], { encoding: "utf8", input: "\n", env: env(e) });
const repos = () => spawnSync("bash", [squad, "--repos"], { encoding: "utf8", env: env({}) }).stdout.trim().split("\n").filter(Boolean);
const real = (p) => fs.realpathSync(p);
for (const n of ["alpha", "beta"]) { fs.mkdirSync(path.join(proj, n)); spawnSync("git", ["init", "-q", path.join(proj, n)]); }

// A repo picked in the panel: the agent starts inline (this terminal is its window) in that folder, and it becomes the last one used
let r = run({ AGENT_DIR: path.join(proj, "alpha") });
assert.equal(r.status, 0, r.stderr);
assert.equal(r.stdout.trim(), `agent --inline --pick in ${real(path.join(proj, "alpha"))}`);
assert.equal(repos()[0], path.join(proj, "alpha"), "the CS picker's list puts it first too (shared last-used folder)");
r = run({ AGENT_DIR: path.join(proj, "beta") });
assert.equal(repos()[0], path.join(proj, "beta"), "the most recent pick comes first");

// Create a new project: made in ~/Projects with a first commit, then the agent starts there
r = run({ AGENT_NEW: "fresh" });
assert.equal(r.stdout.trim(), `agent --inline --pick in ${real(path.join(proj, "fresh"))}`, r.stdout + r.stderr);
assert.ok(spawnSync("git", ["-C", path.join(proj, "fresh"), "log", "--oneline"], { encoding: "utf8" }).stdout.includes("Initial commit"));
assert.equal(repos()[0], path.join(proj, "fresh"));
// a name that isn't a plain folder name is refused, and nothing starts
r = run({ AGENT_NEW: "../escape" });
assert.notEqual(r.status, 0); assert.ok(!fs.existsSync(path.join(tmp, "escape"))); assert.ok(!r.stdout.includes("agent --inline"));

// Browse to a plain folder: the agent starts there, no git init, and it doesn't replace the last repo
const plain = path.join(tmp, "plain"); fs.mkdirSync(plain);
r = run({ AGENT_DIR: plain });
assert.equal(r.stdout.trim(), `agent --inline --pick in ${real(plain)}`);
assert.ok(!fs.existsSync(path.join(plain, ".git")), "a plain folder is left as it is");
assert.equal(repos()[0], path.join(proj, "fresh"), "the last repo is kept");

// The Start picker's "No project" option starts in home without changing the last repo
r = run({ AGENT_DIR: home });
assert.equal(r.stdout.trim(), `agent --inline --pick in ${real(home)}`);
assert.equal(repos()[0], path.join(proj, "fresh"), "home is not added to the recent repo list");

// a folder that doesn't exist: says so, starts nothing
r = run({ AGENT_DIR: path.join(tmp, "gone") });
assert.notEqual(r.status, 0); assert.match(r.stdout, /No such folder/);
// the panel adds a Browse pick to the list, selected, so the pick is visible
// Panel.qml is being split into components; qml is Panel.qml plus every .qml
// file under the plugin root (sorted by path, skipping .git/node_modules/docs)
// so these checks follow the code wherever it lands. panelSrc stays Panel.qml
// only for the assertions that span blocks (position-dependent).
const pluginRoot = path.join(here, "..");
const panelSrc = fs.readFileSync(path.join(pluginRoot, "Panel.qml"), "utf8");
const otherQml = [];
const collectQml = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (![".git", "node_modules", "docs"].includes(e.name)) collectQml(p); }
    else if (e.name.endsWith(".qml") && p !== path.join(pluginRoot, "Panel.qml")) otherQml.push(p);
  }
};
collectQml(pluginRoot);
otherQml.sort();
const qml = panelSrc + "\n" + otherQml.map((f) => fs.readFileSync(f, "utf8")).join("\n");
assert.match(qml, /squadRepos\.indexOf\(p\) < 0\) root\.squadRepos = \[p\]\.concat\(root\.squadRepos\)/, "a folder picked with Browse joins the list");
assert.match(panelSrc, /visible: !fp\.forSquad[\s\S]*?text: "No project"[\s\S]*?root\.squadRepo = root\.home/, "the Start picker offers home without changing Squad's folder choices");
assert.match(qml, /agentHereReady: squadRepo !== "" \|\| squadNewName !== "" \|\| agentHereOpen/, "Start is ready with no folder selected");
assert.match(qml, /"AGENT_DIR=" \+ \(squadRepo !== "" \? squadRepo : root\.home\)/, "no folder selection starts in home");
assert.match(qml, /squadRepos\.indexOf\(squadRepo\) >= 0 \|\| folderPickerByFolder\[squadRepo\]/, "a folder picked with Browse stays selected while the grouped list catches up");
const picks = fs.readFileSync(path.join(home, ".local/state/omarchy/agent-usage-tabs/start-picks"), "utf8").trim().split("\n");
assert.ok(picks.includes(plain), "a folder started from the picker is remembered even without git");
assert.ok(!picks.includes(home), "the home-folder entry is not remembered as a pick");

// With a default agent set, Start launches it directly with its skip-permissions flag (on by default).
const defaultsDir = path.join(home, ".config", "omarchy", "defaults");
fs.mkdirSync(defaultsDir, { recursive: true });
fs.writeFileSync(path.join(bin, "claude"), '#!/bin/bash\necho "claude $* in $PWD"\n', { mode: 0o755 });
fs.writeFileSync(path.join(bin, "kiro-cli"), '#!/bin/bash\necho "kiro-cli $* in $PWD"\n', { mode: 0o755 });
fs.writeFileSync(path.join(defaultsDir, "agent"), "claude\n");
r = run({ AGENT_DIR: path.join(proj, "alpha") });
assert.equal(r.stdout.trim(), `claude --dangerously-skip-permissions in ${real(path.join(proj, "alpha"))}`, r.stdout + r.stderr);

// The settings.json toggle turns the flags off: the agent launches bare.
const settingsDir = path.join(home, ".local", "state", "omarchy", "agent-usage-tabs");
fs.mkdirSync(settingsDir, { recursive: true });
fs.writeFileSync(path.join(settingsDir, "settings.json"), JSON.stringify({ skipPermissions: false }));
r = run({ AGENT_DIR: path.join(proj, "alpha") });
assert.equal(r.stdout.trim().replace(/ +/g, " "), `claude in ${real(path.join(proj, "alpha"))}`, "skipPermissions=false launches with no flags");
fs.writeFileSync(path.join(settingsDir, "settings.json"), JSON.stringify({ skipPermissions: true }));
r = run({ AGENT_DIR: path.join(proj, "alpha") });
assert.equal(r.stdout.trim(), `claude --dangerously-skip-permissions in ${real(path.join(proj, "alpha"))}`, "skipPermissions=true restores the flag");

// Agents with a required subcommand keep it; kiro-cli launches `chat` with its trust flags.
fs.writeFileSync(path.join(defaultsDir, "agent"), "kiro-cli\n");
r = run({ AGENT_DIR: path.join(proj, "alpha") });
assert.equal(r.stdout.trim(), `kiro-cli chat --trust-all-tools --trust-workspace in ${real(path.join(proj, "alpha"))}`, r.stdout + r.stderr);

// An agent the plugin doesn't know still goes through omarchy-agent unchanged.
fs.writeFileSync(path.join(defaultsDir, "agent"), "mcode\n");
r = run({ AGENT_DIR: path.join(proj, "alpha") });
assert.equal(r.stdout.trim(), `agent --inline --pick in ${real(path.join(proj, "alpha"))}`, "unknown agents keep the omarchy-agent path");

// The panel exposes the toggle and marks the Start button while it is on.
assert.match(qml, /skipPermissions: userSettings\.skipPermissions !== undefined/, "the panel reads the skipPermissions setting");
assert.match(qml, /writeSetting\(\["skipPermissions", String\(!root\.skipPermissions\)\]\)/, "the settings switch writes skipPermissions");
assert.match(panelSrc, /visible: root\.skipPermissions[\s\S]*?text: "no prompts"/, "the Start button shows the no-prompts mark");
fs.rmSync(tmp, { recursive: true });
console.log("agent-here: all tests passed");
