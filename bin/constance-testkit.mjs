// Shared setup for Constance's end-to-end tests (constance.test.mjs,
// constance-loop-cli.test.mjs, ...). NOT a test itself — the suite glob only
// runs bin/*.test.mjs.
//
// makeWorld(prefix) builds a scratch world: a mkdtemp root holding a fake
// state dir, a fake bin/ with fake `claude`/`grok`/`devin`/`busctl`/
// `notify-send`, a fresh git repo, a fake home and a fake /proc for the copy
// ramp — plus run/status/until/writeData/git/soon/setLoad/setMem helpers.
// Every test file calls it once and gets its own world and its own mktemp
// fake HOME; the real home is never touched.
//
// Scratch-root order matters: /var/tmp first — the suite sandbox (and some
// worker sandboxes) show it read-only, which is fine because workers only
// READ the coordination files there (the go-file, the home marker). The next
// choice is /run: inside the self-merge suite box /run is a fresh writable
// tmpfs, and it stays visible read-only inside each worker's sandbox — so the
// repo, state and fake bins all work there. ~/.cache is the last resort before
// os.tmpdir(): inside the suite box it lands under /tmp/home/.cache, which is
// INVISIBLE to workers (each worker's /tmp is its own job tmp), so a world
// rooted there can never launch a sandboxed job.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { makeScratchDir } from "./scratch-root.mjs";

export function makeWorld(prefix) {
  const CLI = new URL("./constance.mjs", import.meta.url).pathname;
  // Scratch bases, in order: /var/tmp first (writable on a real system,
  // read-only inside worker sandboxes — fine, workers only READ the
  // coordination files there), /run (a fresh writable tmpfs in the
  // self-merge suite box, still visible read-only inside each worker),
  // ~/.cache, then the project checkout as the last resort: the one
  // writable place every sandbox layer binds. The checkout gets a
  // `.cthome.testkit-` prefix — .gitignore's `.cthome.*/` keeps a killed
  // run's leftover out of git status. Any candidate under /tmp is skipped
  // outright: each worker's /tmp is its own job tmp, so a world rooted
  // there can never launch a sandboxed job.
  // Never inside an Omarchy plugins folder (bin/scratch-root.mjs): the shell
  // reloads every plugin on each write there, so the checkout fallback only
  // applies to a checkout that is not the live plugin folder.
  const tmpIsTmp = (p) => p === "/tmp" || p.startsWith("/tmp/");
  const checkout = new URL("..", import.meta.url).pathname;
  const root = makeScratchDir(prefix, {
    bases: ["/var/tmp", "/run", path.join(os.homedir(), ".cache"), { dir: checkout, prefix: ".cthome.testkit-" }],
    skipTmp: true,
  });
  if (!root) throw new Error(`no writable sandbox-visible scratch root for test world "${prefix}" outside the Omarchy plugins folder; make /var/tmp writable`);
  if (!path.isAbsolute(root)) throw new Error(`test scratch root is not absolute: ${root}`);
  // Children (job tmp dirs, anything else they mkdtemp) land inside the
  // world too, so cleanup removes the whole thing — and in the checkout
  // case it all stays under the ignored .cthome.* name instead of
  // scattering folders.
  process.env.TMPDIR = root;
  // Belt-and-braces guard (the bases above already skip /tmp): a root under
  // /tmp is invisible inside worker sandboxes — each worker's /tmp is its
  // own job tmp — so fail fast with the real cause. The fake HOME's own
  // .cache can land under /tmp too — same trap. Remove the mkdtemp dir
  // before throwing so a failed world never leaks a scratch folder.
  const isUnder = (p, base) => { const rel = path.relative(base, p); return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)); };
  const homeCache = path.join(os.homedir(), ".cache");
  if (tmpIsTmp(root) || (isUnder(homeCache, "/tmp") && isUnder(root, homeCache))) {
    fs.rmSync(root, { recursive: true, force: true });
    throw new Error(`scratch root ${root} is invisible inside worker sandboxes; run with a writable /var/tmp`);
  }
  // A worker's sandbox mounts a tmpfs at /run/user/<uid>; bwrap can only mount
  // onto a path that exists, and inside the suite box /run is a fresh tmpfs
  // where it doesn't. Make it when /run is writable (the suite box); on a real
  // system it already exists or /run is read-only and this is a no-op.
  try { fs.mkdirSync(path.join("/run/user", String(typeof process.getuid === "function" ? process.getuid() : 1000)), { recursive: true }); } catch {}
  const state = path.join(root, "state"), bin = path.join(root, "bin"), repo = path.join(root, "repo");
  if (!path.isAbsolute(bin)) throw new Error(`test fake-bin dir is not absolute: ${bin}`);
  const tabs = path.join(state, "omarchy/agent-usage-tabs");
  fs.mkdirSync(tabs, { recursive: true }); fs.mkdirSync(bin); fs.mkdirSync(repo);
  // A few tests rewrite settings.json as they exercise practice mode and
  // related switches. Keep their fake-world Devin opt-in from being erased by
  // those writes, since the catalog window is intentionally tied to real time.
  if (!fs.__constanceTestSettingsPaths) {
    fs.__constanceTestSettingsPaths = new Set();
    const originalWrite = fs.writeFileSync;
    fs.writeFileSync = function (file, data, options) {
      if (fs.__constanceTestSettingsPaths.has(path.resolve(String(file)))) {
        try {
          const value = typeof data === "string" ? data : (Buffer.isBuffer(data) ? data.toString("utf8") : null);
          if (value != null) {
            const settings = JSON.parse(value);
            if (settings && typeof settings === "object" && !Array.isArray(settings)) {
              settings.constanceDevinPlanQuota = true;
              data = JSON.stringify(settings);
            }
          }
        } catch {}
      }
      return originalWrite.call(this, file, data, options);
    };
  }
  fs.__constanceTestSettingsPaths.add(path.resolve(path.join(tabs, "settings.json")));
  const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
  git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
  fs.writeFileSync(path.join(repo, "a.txt"), "a\n"); git("add", "a.txt"); git("commit", "-qm", "init");
  const soon = (h) => new Date(Date.now() + h * 3600e3).toISOString();
  const writeData = (claudeSession = 0.1, grokPct = 0.1) => fs.writeFileSync(path.join(tabs, "data.json"), JSON.stringify({ generatedAt: Date.now(), agents: [
    { id: "claude", installed: true, signedIn: true, limits: [{ title: "Session", percent: claudeSession, resetsAt: soon(4) }, { title: "Weekly", percent: 0.1, resetsAt: soon(150) }] },
    { id: "grok", installed: true, signedIn: true, limits: [{ title: "Daily", percent: grokPct }] },
    { id: "devin", name: "Devin", installed: true, signedIn: true, limits: [{ title: "Daily", percent: 0.1 }] },
    { id: "copilot", installed: true, signedIn: true, limits: [{ title: "Monthly", percent: 0.94 }] }] }));
  writeData();
  // Practice mode is on by default; the loop tests switch it per goal.
  fs.writeFileSync(path.join(tabs, "settings.json"), JSON.stringify({ constancePractice: false, constanceFirstRunDone: true, constanceDevinPlanQuota: true }));
  // Fake worlds use the fake Devin worker, but `pickDevinModel()` has a real
  // catalog window and live-model cache to consider. Keep the owner explicitly
  // opted into the fake plan quota and confirm a Devin model is installed, so
  // the test world's worker remains available after the catalog window ends.
  fs.writeFileSync(path.join(tabs, "live-models.json"), JSON.stringify({
    devin: {
      at: Date.now(),
      models: [{ id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" }],
    },
  }));
  // Fake grok: the done file path is in the prompt (last argument). Waits for a go-file so the test can
  // look at a running job. A read-only job only reports; an editing job writes the file named in
  // "Only edit these files: X." and commits it — except "add g", which also leaves a stray file.
  fs.writeFileSync(path.join(bin, "grok"), `#!/bin/bash
p="\${@: -1}"; f=$(grep -o '/[^ ]*/.constance/done-[0-9]*.json' <<<"$p" | head -1)
[[ -n "$f" ]] || exit 0   # not a job prompt (the collector runs e.g. "grok models"): never touch the cwd
[[ -e "${root}/home/home-marker" ]] && echo "sandboxed=no" || echo "sandboxed=yes"
grep -q "stray-now" <<<"$p" && echo stray > stray-now.txt
while [[ ! -e "${root}/go" ]]; do sleep 0.2; done
if grep -q "exit now" <<<"$p"; then
  exit 0
elif grep -qi "read-only job" <<<"$p"; then
  echo '{"summary": "cause: a.txt has no b", "commit": "", "files": []}' > "$f"
elif grep -q "sneaky commit" <<<"$p"; then
  sleep 1
  echo s > sneaky.txt; git add sneaky.txt; git commit -qm "grok: sneaky"
  echo '{"summary": "committed outside its list and reported nothing", "commit": "", "files": []}' > "$f"
elif grep -q "add g" <<<"$p"; then
  sleep 1
  echo g > g.txt; git add g.txt; git commit -qm "grok: g"; echo stray > evil.txt
  echo "{\\"summary\\": \\"added g and left a stray\\", \\"commit\\": \\"$(git rev-parse HEAD)\\", \\"files\\": [\\"g.txt\\"]}" > "$f"
else
  sleep 1
  name=$(sed -n 's/^Only edit these files: \\([^ ,]*\\)\\..*/\\1/p' <<<"$p" | head -1); name=\${name:-b.txt}
  before=$(git rev-parse HEAD)
  echo x > "$name"; git add "$name"; git commit -qm "grok: $name" || true
  after=$(git rev-parse HEAD); c=""; [[ "$after" != "$before" ]] && c="$after"
  echo "{\\"summary\\": \\"added \${name%.*}\\", \\"commit\\": \\"$c\\", \\"files\\": [\\"$name\\"]}" > "$f"
fi
`, { mode: 0o755 });
  // Fake devin: same shape as fake grok, but it runs in its own worktree — the done
  // file path and the file it edits both come out of the prompt, and it commits on
  // whatever branch the worktree gave it. Like a careful real agent it runs the
  // prompt's pwd check first: if the folder the prompt names isn't where it was
  // started, or the done file isn't inside that folder, it stops and writes nothing
  // (the job then ends as "exited without writing its done file").
  fs.writeFileSync(path.join(bin, "devin"), `#!/bin/bash
p="\${@: -1}"; f=$(grep -o '/[^ ]*/.constance/done-[0-9]*.json' <<<"$p" | head -1)
[[ -n "$f" ]] || exit 0   # not a job prompt (the collector runs e.g. "grok models"): never touch the cwd
want=$(grep -o 'if it is not exactly [^ ]*, stop now' <<<"$p" | head -1 | sed 's/^if it is not exactly //; s/, stop now$//')
here=$(pwd)
[[ -n "$want" && "$here" == "$want" ]] || { echo "pwd check failed: here=$here want=$want"; exit 1; }
# Its done file goes in its own sandbox tmp (/tmp), never the worktree: workers can't write .constance/.
[[ "$f" == "/tmp/.constance/"* ]] || { echo "done file $f is not in the sandbox tmp"; exit 1; }
while [[ ! -e "${root}/go" ]]; do sleep 0.2; done
name=$(sed -n 's/^Only edit these files: \\([^ ,]*\\)\\..*/\\1/p' <<<"$p" | head -1); name=\${name:-x.txt}
before=$(git rev-parse HEAD)
echo "devin $name" > "$name"; git add "$name"; git commit -qm "devin: $name" || true
if grep -q "sneaky copy" <<<"$p"; then echo cover > cover.txt; git add cover.txt; git commit -qm "devin: cover outside its list" || true; fi
after=$(git rev-parse HEAD); c=""; [[ "$after" != "$before" ]] && c="$after"
# The "selfmerge" marker makes it report its tests passed, so the job can self-merge;
# "failtests" reports them failed, so the job is a candidate for an auto-retry.
t=""; grep -q selfmerge <<<"$p" && t=', "tests": "pass"'; grep -q failtests <<<"$p" && t=', "tests": "fail"'
echo "{\\"summary\\": \\"added \${name%.*} in $here\\", \\"commit\\": \\"$c\\", \\"files\\": [\\"$name\\"]$t}" > "$f"
`, { mode: 0o755 });
  // Fake Constance: delegate (one read-only investigation, then the fix), wait, review, report.
  // Records its arguments.
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/bash
echo "$@" > "${root}/claude-args"
C="node ${CLI}"
$C delegate --agent grok --task "why is b missing? find the cause, change nothing, report in a few lines" >> "${root}/brain.out" 2>&1
$C delegate --agent grok --files b.txt --task "add b" >> "${root}/brain.out" 2>&1
$C delegate --agent grok --files b.txt --task "again" >> "${root}/brain.out" 2>&1 || echo "refused-busy" >> "${root}/brain.out"
$C delegate --agent copilot --files c.txt --task "c" >> "${root}/brain.out" 2>&1 || echo "refused-copilot" >> "${root}/brain.out"
$C delegate --agent grok --files .constance/rules.md --task "edit the rules" >> "${root}/brain.out" 2>&1 || echo "refused-constance" >> "${root}/brain.out"
touch "${root}/go"
$C wait --timeout 30 > "${root}/wait.json"
$C review 1 accept --note "cause confirmed"
$C wait --timeout 30 > "${root}/wait2.json"
$C review 2 accept --note "looks right"
# A merged job never ticks its item: she ticks it herself.
$C check 1 --note "looked"
echo "Report: b added by grok."
`, { mode: 0o755 });
  // A fake home and projects folder: the guard snapshots HOME and ~/Projects, and the tests must
  // never read or touch the real ones. A quiet fake busctl from the start, so no goal's watcher
  // ever listens to the real session bus (the owner's own notifications).
  const fakeHome = path.join(root, "home"); fs.mkdirSync(path.join(fakeHome, "Projects"), { recursive: true });
  fs.writeFileSync(path.join(bin, "busctl"), "#!/bin/bash\nsleep 30\n", { mode: 0o755 });
  // A fake notify-send: "she stops the queue and tells me" must never pop a real notification in a test.
  fs.writeFileSync(path.join(bin, "notify-send"), `#!/bin/bash\nprintf '%s\\n' "$*" >> "${root}/notified.txt"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(fakeHome, "home-marker"), "the real (fake) home is visible\n");
  // A fake /proc for the copy ramp: a calm machine by default (the busy one is set
  // for the held-copy test), and no gap between copy starts so tests stay quick.
  const proc = path.join(root, "proc"); fs.mkdirSync(proc);
  const setLoad = (load) => fs.writeFileSync(path.join(proc, "loadavg"), `${load} 0.50 0.50 1/500 999\n`);
  setLoad("0.10");
  // Copies are held on low memory only (load no longer matters — constance-ramp.mjs).
  const setMem = (availKb) => fs.writeFileSync(path.join(proc, "meminfo"), `MemTotal:       33554432 kB\nMemFree:        ${availKb} kB\nMemAvailable:   ${availKb} kB\n`);
  setMem(20971520);
  // Copy worktrees go in this test's own folder (removed with root), never the real
  // /var/tmp/constance-worktrees, where a real Constance run may have copies going.
  const worktrees = path.join(root, "worktrees");
  const env = { ...process.env, CONSTANCE_WORKTREES: worktrees, HOME: fakeHome, SQUAD_PROJECTS: path.join(fakeHome, "Projects"), XDG_STATE_HOME: state, PATH: `${bin}:${process.env.PATH}`, CONSTANCE_PROC: proc, CONSTANCE_RAMP_GAP_MS: "0", CONSTANCE_TOKENS_GAP_MS: "500", XDG_DATA_HOME: path.join(fakeHome, ".local", "share") };
  const run = (...a) => spawnSync("node", [CLI, ...a], { env, encoding: "utf8" });
  const status = () => JSON.parse(run("status").stdout);
  const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };

  return { CLI, root, state, bin, repo, tabs, fakeHome, worktrees, proc, env, run, status, until, writeData, git, soon, setLoad, setMem };
}
