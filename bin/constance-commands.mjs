// constance-commands.mjs — the CLI command dispatch split out of constance.mjs.
// dispatch(cmd, handlers) holds the same command table constance.mjs's main()
// ran: every command whose handler only needs the shared constance-*.mjs
// modules lives here (note, lesson, check, needs-owner, queue, backlog and the
// other read-only/report commands). The commands whose handlers are the
// driver's internals — sweep, handOut, the drive loop, merges, the watcher —
// still live in constance.mjs and are passed in as `handlers` (keyed by
// command name), so this file never imports constance.mjs (that would be an
// import cycle and would run main()).
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { reviewText, preferOrder, KILO_NOTE } from "./constance-agents.mjs";
import { checklist, parseItemArg } from "./constance-checklist.mjs";
import { addTask, removeTask, queueView } from "./constance-queue.mjs";
import { addLesson } from "./constance-lessons.mjs";
import { recentSignals } from "./constance-notify.mjs";
import { pendingReviews } from "./constance-selfmerge.mjs";
import { readScorecard, scoreRows, sizeHint, rankAgents, scoreLine } from "./constance-scorecard.mjs";
import { effectiveStrikes } from "./constance-strikes.mjs";
import { readBacklog, addItem as addBacklogItem, markTaken, markDone, removeItem as removeBacklogItem, formatItem, KINDS as BACKLOG_KINDS } from "./constance-backlog.mjs";
import { autosplit } from "./constance-autosplit.mjs";
import { fillSpec } from "./constance-specs.mjs";
import { safeGit } from "./constance-git.mjs";
import { logText } from "./constance-logtext.mjs";
import { writeRemoteStatus } from "./constance-remote.mjs";
import { goalReport } from "./constance-report.mjs";
import { logAsk } from "./constance-resume.mjs";
import { routeModel } from "./constance-route.mjs";
import { readMilk } from "./constance-milk.mjs";
import { buildSummary } from "./constance-summary.mjs";
import { reportFor } from "./constance-prodreport.mjs";
import { addInstance } from "./constance-addinstance.mjs";
import { releaseCheck } from "./constance-releasecheck.mjs";
import { status, statusPayload, keepTokens, tokensView, leverageView } from "./constance-statusview.mjs";
import { findStuck, clearStuck, stuckReason } from "./constance-unreserve.mjs";
import { readGoalQueue } from "./constance-goalqueue.mjs";
import { pluginDirGoals } from "./constance-pluginwarn.mjs";
import { store, arg, out, fail, freshData, judged, paceNow, sparePlan, readData, readHistory, asAccepted, readSettings, STATE, writeAtomic } from "./constance-ctx.mjs";

// reviews.json / remote-status.txt live in her state dir; both were one-line
// helpers in constance.mjs next to the commands that used them.
const reviewsFile = () => path.join(store.dir, "reviews.json");
const remoteFile = () => path.join(store.dir, "remote-status.txt");

// `C queue`: the ready-task list for the current goal's project. She fills it
// while planning; an accepted job hands the next one to the same agent at once.
export function queueCmd() {
  const g = store.read().goal;
  if (!g || !g.dir) fail("No goal is running, so there is no project queue.");
  const sub = process.argv[3];
  if (sub === "rm") {
    const id = Number(process.argv[4]);
    if (!removeTask(g.dir, id, store.dir)) fail(`No queued task ${id}.`);
    store.log({ kind: "note", text: `Ready queue: task ${id} removed.` });
    out("removed");
    return;
  }
  const task = arg("--task");
  if (task) {
    const files = arg("--files").split(",").map((x) => x.trim()).filter(Boolean);
    const item = addTask(g.dir, { task, files, agent: arg("--agent"), items: parseItemArg(arg("--item")), title: arg("--title"), goal: g.id }, store.dir);
    store.log({ kind: "note", text: `Ready queue: "${task.slice(0, 80)}" queued (${files.length ? files.join(", ") : "read-only"}${item.agent ? ", for " + item.agent : ", any agent"}).` });
    out(`Queued as task ${item.id}. It goes to ${item.agent || "the finishing agent"} automatically when the current job is accepted.`);
    return;
  }
  const q = queueView(g.dir, store.dir, g.id);
  if (!q.length) { out("The ready queue is empty."); return; }
  out(q.map((t) => `${t.id}. ${t.task}${t.files.length ? `  [${t.files.join(", ")}]` : "  [read-only]"}${t.agent ? `  → ${t.agent}` : ""}`).join("\n"));
}

// `backlog`: the project's worthwhile-work list (list | add --kind K --text T [--files a,b] | take N --job ID | done N | rm N).
export function backlogCmd() {
  const g = store.read().goal;
  const dir = arg("--dir") ? path.resolve(arg("--dir")) : g?.dir;
  if (!dir) fail("No goal is running: pass --dir PROJECT.");
  const sub = process.argv[3], n = Number(process.argv[4]);
  if (sub === "add") {
    try { const it = addBacklogItem(dir, { kind: arg("--kind", "task"), text: arg("--text"), files: arg("--files").split(",").map((x) => x.trim()).filter(Boolean) }); out(`Backlog #${it.id}: ${formatItem(it)}`); }
    catch (e) { fail(`${e.message} (kinds: ${BACKLOG_KINDS.join(", ")})`); }
    return;
  }
  if (sub === "take") { if (!markTaken(dir, n, Number(arg("--job")) || 0)) fail(`No backlog item ${n}.`); return out(`Backlog #${n} marked as handed out.`); }
  if (sub === "done") { if (!markDone(dir, n)) fail(`No backlog item ${n}.`); return out(`Backlog #${n} done.`); }
  if (sub === "rm") { if (!removeBacklogItem(dir, n)) fail(`No backlog item ${n}.`); return out(`Backlog #${n} removed.`); }
  const items = readBacklog(dir);
  out(items.length ? items.map((it) => `#${it.id} ${it.done ? "[done] " : it.job !== null ? `[job ${it.job}] ` : ""}${formatItem(it)}`).join("\n") : "The backlog is empty.");
}

// `check N`: she ticks an item she did herself.
export function checkCmd() {
  const n = Number(process.argv[3]), note = arg("--note");
  const g = store.read().goal;
  if (!g) fail("No goal.");
  const total = checklist(g, []).total;
  if (!(Number.isInteger(n) && n >= 1 && n <= total)) fail(`Pick an item from 1 to ${total}.`);
  store.update((s) => { s.goal.checked = { ...(s.goal.checked || {}), [n]: note || "done by Constance" }; });
  store.log({ kind: "note", text: `Item ${n} done${note ? ": " + note : ""}.` });
  out(`Item ${n} ticked.`);
}

// `job ID`: one job in full for the panel's card.
// `C report`: the current (or last) goal's full report, for the panel's Show report.
export function reportCmd() {
  const id = process.argv[3], current = store.read().goal;
  const g = id
    ? [current, ...readHistory()].find((goal) => goal && String(goal.id) === id)
    : current;
  if (!g) fail(id ? `No goal ${id}.` : "No goal yet.");
  out({ id: g.id, status: g.status, report: goalReport(store.dir, g) });
}

export function jobCmd() {
  const id = Number(process.argv[3]);
  const s = store.read(), j = s.jobs.find((x) => x.id === id);
  if (!j) fail(`No job ${id}.`);
  const { guardBefore, ...rest } = j;
  out({ ...rest, summary: reviewText(j.agent, rest.summary || ""), log: store.readLog(2000).filter((e) => e.job === id && e.kind !== "practice").slice(-20) });
}

// `split`: autosplit a goal's text into ready-to-delegate jobs (one per
// checklist item, disjoint file lists, deeper-test padding) printed as JSON —
// for planning a big goal. Defaults to the running goal's text and folder;
// --goal/--dir override.
export function splitCmd() {
  const g = store.read().goal;
  const text = arg("--goal") || g?.text;
  const dir = arg("--dir") ? path.resolve(arg("--dir")) : g?.dir;
  if (!text) fail("No goal is running: pass --goal TEXT (and --dir PROJECT).");
  let files = [];
  if (dir) {
    const r = safeGit(dir, ["ls-files"]);
    if (r.status === 0) files = r.stdout.split("\n").filter(Boolean);
  }
  try { out(autosplit(text, { files, scorecard: scoreRows(readScorecard(store.dir)), agent: arg("--agent") || null, min: Number(arg("--min")) || 15 })); }
  catch (e) { fail(e.message); }
}

// `spec KIND --what ... --files a,b --accept ... [--notes ...]`: fill a job-spec
// template (constance-specs.mjs) and print it — a precise task text for
// `delegate --task`.
export function specCmd() {
  const kind = process.argv[3] && !process.argv[3].startsWith("--") ? process.argv[3] : "";
  try {
    out(fillSpec(kind, { what: arg("--what"), files: arg("--files").split(",").map((x) => x.trim()).filter(Boolean), accept: arg("--accept"), notes: arg("--notes") }));
  } catch (e) { fail(e.message); }
}

function remoteCmd() {
  // The phone-safe summary (constance-remote.mjs): written to her state dir,
  // nothing is sent anywhere and no port is opened. Prints the file's path.
  writeRemoteStatus(statusPayload(), remoteFile());
  out(remoteFile());
}

function agentsCmd() {
  const d = freshData(), guards = store.read().guards || {}, card = readScorecard(store.dir), rows = scoreRows(card);
  const all = judged(d), order = rankAgents(all.filter((a) => a.available).map((a) => a.id), card);
  // Available agents first, best scorecard first — except Devin leads while
  // it is available and kilo sits right behind it (preferOrder); each with
  // its record and a size hint.
  const sorted = preferOrder([...order.map((id) => all.find((a) => a.id === id)), ...all.filter((a) => !a.available)]);
  out(sorted.map((a) => {
    const row = rows.find((r) => r.agent === a.id), h = sizeHint(row);
    const sc = a.available ? `  [${row ? scoreLine(row) : "no reviewed jobs yet"}; ${h.note}: up to ${h.maxFiles} file${h.maxFiles === 1 ? "" : "s"} a job]` : "";
    const nx = typeof a.next === "string" && a.next ? `  → ${a.next}` : "";
    return `${a.available ? "AVAILABLE  " : "skip       "}${a.id.padEnd(12)} ${a.reason}${effectiveStrikes(guards[a.id], card.agents?.[a.id]?.recent) ? `  (guardrail strikes: ${effectiveStrikes(guards[a.id], card.agents?.[a.id]?.recent)} — smaller tasks only)` : ""}${sc}${a.id === "kilo" ? `  (${KILO_NOTE})` : ""}${nx}`;
  }).join("\n"));
}

function paceCmd() { out(paceNow(freshData())); }

function scorecardCmd() {
  const rows = scoreRows(readScorecard(store.dir));
  out(rows.length ? rows.map((r) => `${scoreLine(r)} — ${sizeHint(r).note}`).join("\n") : "No reviewed jobs yet.");
}

function spareCmd() {
  const g = store.read().goal;
  const p = sparePlan(arg("--dir") ? path.resolve(arg("--dir")) : g?.dir);
  out(p.picks.length ? [p.reason, ...p.picks.flatMap((x) => x.items.map((it) => `${x.agent}: #${it.id} ${formatItem(it)}`))].join("\n") : p.reason);
}

function signalsCmd() { out(recentSignals(store.dir, 20)); }

// The whole log as plain text (the panel's Copy all): every entry, practice prompts in full.
function logCmd() {
  const names = Object.fromEntries((readData().agents || []).map((a) => [a.id, a.name || a.id]));
  process.stdout.write(logText(store.readLog(Infinity), (id) => names[id] || id));
}

// `summary`: the panel's "Copy summary" — a plain-text board snapshot
// (constance-summary.mjs), capped at 80 lines.
function summaryCmd() {
  const s = store.read(), d = readData();
  const records = keepTokens();
  const tv = tokensView(s, d, records);
  out(buildSummary({
    current: s.goal || null,
    items: checklist(s.goal, asAccepted(s.jobs)).items,
    history: readHistory(),
    queue: readGoalQueue(store.dir).goals,
    jobs: s.jobs,
    leverage: leverageView(s, tv.goal?.total ?? null),
    log: store.readLog(Infinity),
  }));
}

// `prodreport [goalId]`: the "Copy productivity report" text — reportFor()
// gathers the numbers from her state dir for the given goal, or the latest
// finished one when no id is passed.
function prodreportCmd() {
  try { out(reportFor(store.dir, process.argv[3] || null)); }
  catch (e) { fail(`constance-prodreport: ${e.message}`); }
}

function reviewsCmd() { out(pendingReviews(reviewsFile())); }

function noteCmd() { store.log({ kind: "note", text: process.argv.slice(3).join(" ") }); out("noted"); }

function lessonCmd() {
  const text = process.argv.slice(3).join(" ").trim();
  if (!text) fail("Usage: lesson TEXT");
  addLesson(text, store.dir);
  store.log({ kind: "lesson", text });
  out("lesson added");
}

// `add-instance`: create the next missing Constance state dir (B, then C) —
// the panel's "add Constance" button. addInstance() picks the first id whose
// dir doesn't exist and makes it; prints exactly one JSON line: {"id":"B"},
// {"full":true} when A/B/C all exist, or {"error":...} with exit 1.
function addInstanceCmd() {
  try {
    process.stdout.write(JSON.stringify(addInstance()) + "\n");
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: String(e?.message || e) }) + "\n");
    process.exit(1);
  }
}

// `plan-recheck`: drops the empty marker collect.mjs watches (its PLAN_RECHECK
// is <OUT_DIR>/plan-recheck, and STATE here is that same agent-usage-tabs dir).
// The next collector run re-reads every plan; nothing runs the collector here.
function planRecheckCmd() {
  const file = path.join(STATE, "plan-recheck");
  writeAtomic(file, "");
  out("Plan re-check requested: the next collector run re-reads every plan.");
}

function needsOwnerCmd() {
  const text = process.argv.slice(3).join(" ").trim();
  if (!text) fail("Usage: needs-owner TEXT");
  logAsk(path.join(store.dir, "asks.jsonl"), { reason: text });
  store.update((s) => { if (s.goal && typeof s.goal === "object") s.goal.needsOwner = text; });
  store.log({ kind: "needs-you", text });
  out(`noted: the goal queue waits for the owner after this goal — reason: it needs you; next: do what it asks, then the queue moves on`);
}

function routeCmd() {
  const step = process.argv[3];
  if (!step) fail("Usage: route STEP");
  out(routeModel(step, { milk: readMilk(readSettings()) }));
}

// `unreserve`: lists jobs whose file reservations are stuck
// (constance-unreserve.mjs) — a dead pid, or held with nothing to start it.
// Changes nothing; `unreserve --yes` stops exactly the listed ones, which
// frees their files. finished/conflict jobs are never listed: they hold
// files until review on purpose.
function unreserveCmd() {
  const s = store.read();
  const goalRunning = s.goal?.status === "running";
  const stuck = findStuck(s.jobs, { goalRunning });
  const rows = stuck.map((j) => ({ id: j.id, agent: j.agent, status: j.status, reason: stuckReason(j, { goalRunning }), files: j.files || [] }));
  if (process.argv.includes("--yes")) {
    const cleared = clearStuck(stuck);
    if (!cleared.length) { out(rows.length ? "Nothing changed: the stuck jobs moved on since the list." : "No stuck jobs."); return; }
    for (const c of cleared) out(`Job ${c.id} (${c.agent || "?"}): was ${c.was} — ${c.reason}${c.files.length ? ` — files freed: ${c.files.join(", ")}` : ""}`);
    store.log({ kind: "note", text: `unreserve: cleared ${cleared.length} stuck job${cleared.length === 1 ? "" : "s"} (${cleared.map((c) => c.id).join(", ")}).` });
    return;
  }
  if (process.argv.includes("--json")) { out(rows); return; }
  if (!rows.length) { out("No stuck jobs: nothing is holding files it can't finish or start."); return; }
  out(rows.map((r) => `${r.id}. ${r.agent || "?"} — ${r.status} — ${r.reason}${r.files.length ? ` — files: ${r.files.join(", ")}` : ""}`).join("\n"));
  out("Run `unreserve --yes` to stop them and free their files.");
}

// `plugin-dir-goals [--json]`: every Constance instance's saved or queued
// goals whose folder is the live plugin folder (constance-pluginwarn.mjs).
// They can never start — resolveDir refuses them — so the panel warns instead
// of offering a start. Read-only, and instance-free: it scans A, B and C.
function pluginDirGoalsCmd() {
  const rows = pluginDirGoals();
  if (process.argv.includes("--json")) { out(rows); return; }
  if (!rows.length) { out("No goals point at the plugin folder."); return; }
  out(rows.map((r) => `Constance ${r.instance}: ${r.kind === "queue" ? "queued goal" : "goal"} ${r.id} — ${r.dir}`).join("\n"));
}

// `release-check [--json]`: is constance-next ready to install into the live
// plugin folder? Read-only (bin/constance-releasecheck.mjs) — it prints the
// safe `git pull --ff-only` command but never runs it. Folders and branch come
// from CONSTANCE_RELEASE_LIVE / _WORK / _BRANCH or the defaults.
function releaseCheckCmd() {
  const r = releaseCheck({});
  if (process.argv.includes("--json")) { out(r); return; }
  out(r.line);
  if (!r.checked) return;
  out(`ahead: ${r.ahead ?? "?"}   behind: ${r.behind ?? "?"}`);
  out(`work version: ${r.workVersion || "?"}`);
  out(`live version: ${r.liveVersion || "?"}`);
  out(`live changes: ${r.dirty.length ? r.dirty.join(", ") : "none"}`);
  out(`install: ${r.command}`);
}

const USAGE = "Usage: constance.mjs start|status|remote|agents|scorecard|pace|jobs|job|delegate|wait|review|reviews|check|needs-owner|note|lesson|queue|backlog|spare|goals|signals|log|summary|prodreport|watch|selfmerge|route|handoff|batchreview|split|spec|takeover|report|add-instance|plan-recheck|levels|unreserve|plugin-dir-goals|release-check|stop|recover";

// The command table constance.mjs's main() ran, in the same order. Commands
// marked (handler) are the driver's internals and must be supplied by
// constance.mjs in `handlers`; the rest are owned here. Unknown commands and a
// missing handler both end in the same usage line main() printed.
export async function dispatch(cmd, handlers = {}) {
  const h = (name) => {
    const f = handlers[name];
    if (typeof f !== "function") fail(`constance-commands: "${name}" is handled by constance.mjs, which didn't provide it`);
    return f;
  };
  if (cmd === "start") h("start")();
  else if (cmd === "drive") return h("drive")();
  else if (cmd === "status") status();
  else if (cmd === "remote") remoteCmd();
  else if (cmd === "agents") agentsCmd();
  else if (cmd === "pace") paceCmd();
  else if (cmd === "jobs") h("jobs")();
  else if (cmd === "queue") queueCmd();
  else if (cmd === "backlog") backlogCmd();
  else if (cmd === "scorecard") scorecardCmd();
  else if (cmd === "spare") spareCmd();
  else if (cmd === "signals") signalsCmd();
  else if (cmd === "log") logCmd();
  else if (cmd === "summary") summaryCmd();
  else if (cmd === "prodreport") prodreportCmd();
  else if (cmd === "watch") return h("watch")();
  // Internal: the detached half of a self-merge (spawned by maybeSelfMerge).
  else if (cmd === "selfmerge") h("selfmerge")(Number(process.argv[3]));
  else if (cmd === "delegate") h("delegate")();
  else if (cmd === "wait") return h("wait")();
  else if (cmd === "review") h("review")();
  else if (cmd === "reviews") reviewsCmd();
  else if (cmd === "note") noteCmd();
  else if (cmd === "lesson") lessonCmd();
  else if (cmd === "stop") h("stop")();
  else if (cmd === "takeover") h("takeover")();
  else if (cmd === "goals") h("goals")();
  else if (cmd === "check") checkCmd();
  else if (cmd === "job") jobCmd();
  else if (cmd === "report") reportCmd();
  else if (cmd === "add-instance") addInstanceCmd();
  else if (cmd === "plan-recheck") planRecheckCmd();
  else if (cmd === "needs-owner") needsOwnerCmd();
  else if (cmd === "route") routeCmd();
  else if (cmd === "handoff") h("handoff")();
  else if (cmd === "batchreview") h("batchreview")();
  else if (cmd === "split") splitCmd();
  else if (cmd === "spec") specCmd();
  else if (cmd === "recover") h("recover")();
  else if (cmd === "levels") levelsCmd();
  else if (cmd === "unreserve") unreserveCmd();
  else if (cmd === "plugin-dir-goals") pluginDirGoalsCmd();
  else if (cmd === "release-check") releaseCheckCmd();
  else fail(USAGE);
}

// `C levels show|set ...`: the sandbox levels CLI (bin/constance-levels-cli.mjs)
// under the same front door as every other command. It only passes the args
// through; nothing is turned on unless the owner runs `set` themselves.
export function levelsCmd(args = process.argv.slice(3)) {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "constance-levels-cli.mjs");
  const r = spawnSync(process.execPath, [cli, ...args], { stdio: "inherit" });
  process.exitCode = r.status ?? 1;
}
