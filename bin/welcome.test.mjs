// The first-run welcome screen: a sub-view like the others, shown once until
// "Got it" writes welcomeDismissed into settings.json. Source-level checks,
// same style as the other Panel.qml tests.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applySetting, ALLOWED } from "./settings-set.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
// Panel.qml is about to be split into component files; read the concatenation
// of every .qml under the plugin root (sorted by path) so the checks keep
// working wherever a snippet lands. `panelQml` stays Panel.qml-only for the
// assertions that depend on ordering inside that file.
const panelQml = fs.readFileSync(path.join(root, "Panel.qml"), "utf8");
function allQml() {
  const files = [];
  const skip = new Set([".git", "node_modules", "docs"]);
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!skip.has(e.name)) walk(p); }
      else if (e.name.endsWith(".qml")) files.push(p);
    }
  };
  walk(root);
  return files.sort().map((f) => fs.readFileSync(f, "utf8")).join("\n");
}
const qml = allQml();

assert.ok(qml.includes("property bool welcomeOpen"), "welcomeOpen property exists");
assert.match(qml, /subView: squadOpen \|\| addOpen \|\| settingsOpen \|\| agentHereOpen \|\| constanceOpen \|\| welcomeOpen/, "welcome counts as a sub-view");
assert.match(qml, /leaveSubView\(\) \{[^}]*welcomeOpen = false/, "Back closes the welcome view");
// Position-dependent: these regexes span blocks/regions, so they stay on
// Panel.qml-only text (see panelQml above) until the split jobs move them.
assert.match(panelQml, /function maybeShowWelcome\(\)[\s\S]*?settingsLoaded[\s\S]*?welcomeDismissed === true[\s\S]*?autoOpened[\s\S]*?welcomeOpen = true/, "maybeShowWelcome gates on settings loaded, not dismissed, user-opened, no other sub-view");
assert.match(qml, /function dismissWelcome\(\) \{ writeSetting\(\["welcomeDismissed", "true"\]\); welcomeOpen = false \}/, "Got it persists the dismissal");
assert.match(panelQml, /settingsLoaded = true[\s\S]*?maybeShowWelcome/, "settings load triggers the welcome check");
assert.match(panelQml, /onOpenedChanged:[\s\S]*?maybeShowWelcome/, "panel open triggers the welcome check");
assert.match(panelQml, /WelcomeView \{[\s\S]*?open: root\.welcomeOpen/, "WelcomeView binds open to welcomeOpen");
assert.match(qml, /id: welcomeView[\s\S]*?visible: open/, "welcomeView shows while open");
assert.ok(qml.includes('text: "Got it"'), "dismiss button label");
assert.equal((qml.match(/modelData\.t/g) || []).length >= 3, true, "three tips rendered from the model");
assert.match(qml, /name === "welcome"\) root\.welcomeOpen = true/, "view(welcome) IPC hook for screenshots/tests");
assert.match(qml, /root\.welcomeOpen \? "Welcome"/, "header title shows Welcome");

// settings-set accepts the new key and round-trips it.
assert.ok(ALLOWED.includes("welcomeDismissed"), "welcomeDismissed is an allowed setting");
assert.deepEqual(JSON.parse(JSON.stringify(applySetting({}, "welcomeDismissed", "true"))), { welcomeDismissed: true });
assert.throws(() => applySetting({}, "welcomeDismissed", "yes"), /true or false/);

console.log("welcome: all tests passed");
