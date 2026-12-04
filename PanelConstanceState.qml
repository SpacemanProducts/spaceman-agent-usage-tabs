import QtQuick
import Quickshell
import Quickshell.Io
import "constance-last-goal.js" as LastGoal

// Constance's panel state, extracted verbatim from Panel.qml lines 659-1043:
// the constanceOpen/constanceTyping/constanceLogPointing flags, the copy
// helpers, every constance* property and derived binding (instance switcher,
// practice/model/active/finished, board, stage, rev, goal queue, scorecard,
// header tiles, Milk Opus, Brain, week wire), the goal/job/log/agent helper
// functions, and the constanceLastReader Process. toggleConstance stays in
// Panel.qml, as does everything from the constanceNow Timer onward.
// `root` is the Panel; every Panel member this block does not own is reached
// as root.* — including the constance* Processes (constanceReader,
// constanceStarter, constanceStopper, constanceAdder), the constancePanel
// view, pickersLogic's repoLister/zenityCheck and the squad picker aliases.
// constanceLastReader is defined here; the later wiring job re-exposes the
// moved members on the Panel as aliases.
Item {
  id: constanceState

  required property var root
  // Panel.qml's goal-box view (an id there, so it comes in as a property).
  property var constancePanel: null

  // Constance (the C button): the owner gives her a goal; bin/constance.mjs runs her in the background as Claude Code
  // (Opus) on his paid plan, hands routine pieces to free agents under their limits, reviews what comes back and
  // reports. This screen shows the goal box, every agent and what it is working on, her pace, Stop, and the log.
  // She keeps working with the panel closed; the job file lets her pick up after a shell restart (recover, at load).
  property bool constanceOpen: false
  property bool constanceTyping: false
  // The pointer is over the log: mouse drags select text there instead of scrolling the panel.
  property bool constanceLogPointing: false
  // Copy to the clipboard with wl-copy (the text is one argument, so nothing is run through a shell).
  function copyText(t) { Quickshell.execDetached(["wl-copy", "--", String(t)]) }
  // Copy all: the whole log.jsonl, not just the entries shown, with practice prompts in full.
  function copyConstanceLog() {
    Quickshell.execDetached(root.constanceInstanceArgv().concat(["bash", "-c", 'node "$1" log | wl-copy', "copy-log", root.pluginDir + "/bin/constance.mjs"]))
  }
  // Copy summary: a short report (goals, checklist, failed jobs, leverage, last log lines), not the raw log.
  function copyConstanceSummary() {
    Quickshell.execDetached(root.constanceInstanceArgv().concat(["bash", "-c", 'node "$1" summary | wl-copy', "copy-summary", root.pluginDir + "/bin/constance.mjs"]))
  }
  onConstanceOpenChanged: if (!constanceOpen) { constancePanel.goalArea.focus = false; constanceTyping = false }
  property var constance: ({ goal: null, jobs: [], agents: [], pace: null, log: [], practice: true, queue: [], signals: [] })
  property string constanceError: ""
  // The Constance instances A/B/C (panel/constance/InstanceSwitcher.qml): the switcher picks which
  // instance's goal, jobs, queue and log the panel shows; the overview lists them all. A is the
  // default and sets no env; B and C run constance.mjs with CONSTANCE_INSTANCE=<id> (bin/constance-ctx.mjs).
  property int constanceInstance: 0
  readonly property var constanceInstanceIds: ["A", "B", "C"]
  function constanceInstanceId() {
    var id = constanceInstanceIds[constanceInstance]
    return id === "A" ? "" : String(id || "")
  }
  // Extra environment for a constance.mjs Process: {} for A (the default), {CONSTANCE_INSTANCE: "B"|"C"} otherwise.
  function constanceInstanceEnv() {
    var id = constanceInstanceId()
    return id === "" ? ({}) : ({ "CONSTANCE_INSTANCE": id })
  }
  // argv prefix for execDetached copies of constance.mjs: ["env", "CONSTANCE_INSTANCE=B"] or [] for A.
  function constanceInstanceArgv() {
    var id = constanceInstanceId()
    return id === "" ? [] : ["env", "CONSTANCE_INSTANCE=" + id]
  }
  // The switcher's rows are the status overview's instance rows (bin/constance-overview.mjs):
  // only instances whose state dir exists get a row, in A/B/C order. constanceInstance still
  // indexes constanceInstanceIds for the CONSTANCE_INSTANCE env; the switcher index is the
  // selected instance's position inside the (possibly shorter) row list.
  function constanceOverviewRows() {
    var o = constance.overview
    return o && Array.isArray(o.rows) ? o.rows : []
  }
  function constanceSwitchIds() {
    return constanceOverviewRows().map(function(r) { return String(r.id || "") })
  }
  function constanceSwitchIndex() {
    var cur = constanceInstanceIds[constanceInstance]
    var ids = constanceSwitchIds()
    for (var i = 0; i < ids.length; i++) if (ids[i] === cur) return i
    return 0
  }
  // row.folder is "name (full/path)"; the switcher wants a path it can basename.
  function constanceSwitchFolder() {
    var rows = constanceOverviewRows()
    var row = rows[constanceSwitchIndex()]
    var f = row ? String(row.folder || "") : ""
    var m = f.match(/\((.*)\)\s*$/)
    return m ? m[1] : f
  }
  function constanceSwitchMoved(i) {
    var j = constanceInstanceIds.indexOf(constanceSwitchIds()[i])
    if (j < 0) return
    constanceInstance = j
    refreshConstance()
  }
  // The switcher's "+" adds the next missing instance: the first of B/C with no
  // overview row (a row exists only once its state dir does), or "" when both
  // exist and there is nothing to add.
  function constanceNextAddId() {
    var have = {}
    var rows = constanceOverviewRows()
    for (var i = 0; i < rows.length; i++) have[String(rows[i].id || "")] = true
    if (!have["B"]) return "B"
    if (!have["C"]) return "C"
    return ""
  }
  // `add-instance` is instance-free — it makes the next missing B/C state dir —
  // so, unlike the other constance.mjs Processes, it binds no CONSTANCE_INSTANCE.
  function constanceAddInstance() {
    if (root.constanceAdder.running) return
    var script = root.pluginDir + "/bin/constance.mjs"
    root.constanceAdder.command = ["node", script, "add-instance"]
    root.constanceAdder.running = true
  }
  // Practice mode (off unless the owner turns it on): she plans and logs every handoff prompt but launches nothing.
  readonly property bool constancePractice: root.userSettings.constancePractice !== undefined
    ? root.userSettings.constancePractice === true : root.setting("constancePractice", false) === true
  // The model she is actually running on, read from the status payload's brain pick: the lead
  // pick's display name first, then the brain's own model name. Only a Claude brain — or no
  // brain reported at all — may fall back to the goal model; a non-Claude brain with no
  // reported model returns "" so the line shows plain "Lead Chef", never a guessed "Opus".
  readonly property string constanceModel: {
    var b = root.constance.brain
    var lead = b && b.lead && b.lead.model ? b.lead.model : null
    var m = lead && lead.name ? String(lead.name) : ""
    if (m === "" && b && b.model) m = String(b.model)
    if (m === "" && lead && lead.id) m = String(lead.id)
    if (m === "") {
      if (b && b.id && b.id !== "claude") return ""
      var g = root.constance.goal && root.constance.goal.model ? String(root.constance.goal.model) : "opus"
      m = g.charAt(0).toUpperCase() + g.slice(1)
    }
    return m
  }
  readonly property bool constanceActive: !!constance.goal && (constance.goal.status === "running" || constance.goal.status === "paused")
  // A goal that ended folds into one "Last goal" line, so an idle panel opens with the
  // new-goal box up front; the line's Show report chip unfolds the full goal, its report,
  // checklist and jobs. Folded again every time her panel opens.
  readonly property bool constanceFinished: LastGoal.finished(constance.goal)
  property bool constanceLastOpen: false
  // The full report, fetched on Show report (`C report`): the goal record keeps only
  // its last 4000 characters. Shown only for the goal it was fetched for.
  property string constanceLastReport: ""
  property string constanceLastReportId: ""
  function toggleLastGoal() {
    constanceLastOpen = !constanceLastOpen
    if (constanceLastOpen && !constanceLastReader.running) constanceLastReader.running = true
  }
  Process {
    id: constanceLastReader
    command: ["node", root.pluginDir + "/bin/constance.mjs", "report"]
    environment: root.constanceInstanceEnv()
    stdout: StdioCollector {
      onStreamFinished: { try { var d = JSON.parse(String(text || "")); if (d && d.id) { root.constanceLastReport = String(d.report || ""); root.constanceLastReportId = String(d.id) } } catch (e) {} }
    }
  }
  // Release check (bin/constance.mjs release-check --json): is a newer plugin
  // ready to install? It runs when her screen opens and on each refresh, at
  // most once a minute — never on the 3 s status timer's own beat. The parsed
  // answer is mirrored onto constancePanel.constanceRelease for the one calm
  // line in PanelConstance.qml; the panel only reads it, it never installs.
  property var constanceRelease: null
  property real constanceReleaseAt: 0
  function maybeConstanceRelease() {
    if (constanceReleaseRunner.running) return
    var now = Date.now()
    if (now - constanceReleaseAt < 60000) return
    constanceReleaseAt = now
    // Instance-free like add-instance: release-check compares the plugin
    // worktree with the live install, so it binds no CONSTANCE_INSTANCE.
    var script = root.pluginDir + "/bin/constance.mjs"
    constanceReleaseRunner.command = ["node", script, "release-check", "--json"]
    constanceReleaseRunner.running = true
  }
  Process {
    id: constanceReleaseRunner
    running: false
    stdout: StdioCollector {
      onStreamFinished: {
        var d = null
        try { var p = JSON.parse(String(text || "")); if (p && typeof p === "object" && !Array.isArray(p)) d = p } catch (e) {}
        constanceRelease = d
        if (constancePanel) constancePanel.constanceRelease = d
      }
    }
  }
  function refreshConstance() {
    maybeConstanceRelease()
    if (!root.constanceReader.running) root.constanceReader.running = true
  }
  function startConstance(goal) {
    var text = String(goal || "").trim()
    if (text === "" || root.constanceStarter.running) return
    constanceError = ""
    var where = root.squadNewName !== "" ? ["--new", root.squadNewName] : ["--dir", root.squadRepo !== "" ? root.squadRepo : root.home]
    root.constanceStarter.command = ["node", root.pluginDir + "/bin/constance.mjs", "start", "--goal", text].concat(where)
    root.constanceStarter.running = true
  }
  function stopConstance() { root.constanceStopper.running = true }
  // Her state dir (same one constance.mjs uses): the Keep going button drops keep-going.json here,
  // naming the window that paused her; pace() honors it until that window resets. A is the base dir,
  // B and C the -b/-c siblings (bin/constance-instances.mjs stateDir), so it follows the shown instance.
  readonly property string constanceStateBase: (Quickshell.env("XDG_STATE_HOME") || root.home + "/.local/state") + "/omarchy/agent-usage-tabs/constance"
  readonly property string constanceDir: constanceInstanceId() === "" ? constanceStateBase : constanceStateBase + "-" + constanceInstanceId().toLowerCase()
  function keepConstanceGoing() {
    var p = constance.pace
    if (!p || p.mode !== "stop" || !p.title) return
    var payload = JSON.stringify({ title: p.title, resetsAt: p.until === undefined ? null : p.until, at: Date.now() })
    Quickshell.execDetached(["bash", "-c", 'mkdir -p "$1" && printf "%s" "$2" > "$1/keep-going.json"', "_", constanceDir, payload])
  }
  function constanceAgentName(id) {
    for (var i = 0; i < root.rawAgents.length; i++) if (root.rawAgents[i].id === id) return root.rawAgents[i].name || id
    return id
  }
  // The job an agent is running right now, or null.
  function constanceJobOf(id) {
    var js = constance.jobs || []
    for (var i = 0; i < js.length; i++) if (js[i].agent === id && js[i].status === "running") return js[i]
    return null
  }
  // One row per running or held copy of a multi-copy agent (Devin 1..20), so each worker
  // is tracked separately instead of collapsing into a single agent row.
  function constanceCopyRows(a) {
    var rows = [], js = constance.jobs || []
    for (var i = 0; i < js.length; i++) {
      var j = js[i]
      if (j.agent !== a.id || !j.worker || (j.status !== "running" && j.status !== "waiting" && j.status !== "held")) continue
      rows.push({ id: a.id, worker: j.worker, job: j, available: true, reason: "", account: (j.account && j.account.label) || a.account || "", resetsAt: null, blockTitle: null })
    }
    return rows
  }
  // "Devin copies: 3/10 · 2 held: machine busy: load 7.1 on 8 cores (starts under 6.4)".
  function constanceCopiesLine(c) {
    if (!c) return ""
    var line = constanceAgentName(c.agent) + " copies: " + c.running + "/" + c.limit
    if (c.held > 0) line += " · " + c.held + " held: " + c.heldReason
    return line
  }
  function constanceGoalLine() {
    var g = constance.goal
    if (!g) return ""
    var st = { running: "Working on", paused: "Paused on", done: "Done", stopped: "Stopped", failed: "Couldn't finish" }[g.status] || g.status
    return st + ": " + g.text
  }
  function constanceLogLine(e) {
    var who = e.agent ? (e.worker || constanceAgentName(e.agent)) + (e.account ? " (" + e.account + ")" : "") : ""
    var head = { goal: "Goal", handoff: "Job " + e.job + " → " + who, practice: "Practice job " + e.job + " → " + who + (e.reason ? " (" + e.reason + ")" : ""),
                 returned: "Job " + e.job + " back from " + who, held: "Job " + e.job + " → " + who + " (held)", model: "Model",
                 review: "Job " + e.job + (e.verdict === "accept" ? " accepted" : " sent back"), report: "Report", paused: "Paused",
                 signal: "Signal", queue: "Queue",
                 resumed: "Resumed", stopped: "Stopped", failed: "Failed", note: "Note" }[e.kind] || e.kind
    var line = Qt.formatDateTime(new Date(Number(e.at)), "h:mm AP") + "  " + head + (e.text ? ": " + e.text : "")
    if (e.kind === "practice") line += "\n" + String(e.prompt || "")   // the whole handoff prompt, so the owner can check it
    return line
  }
  // Constance's own row: the model she runs on and her session/weekly percentages (from her pace
  // windows), instead of a pace-mode word.
  function constanceClaudeLine() {
    var p = root.constance.pace, parts = []
    if (p && p.windows) for (var i = 0; i < p.windows.length; i++) parts.push(p.windows[i].title + " " + Math.round(Number(p.windows[i].used) * 100) + "%")
    var chef = root.constanceModel ? "Lead Chef (" + root.constanceModel + ")" : "Lead Chef"
    if (parts.length) return chef + " — " + parts.join(" · ")
    return chef + (p && p.mode && p.mode !== "normal" ? " — " + p.mode + " pace" : "")
  }
  // The agent list split for display: Constance herself, agents she can use right now (free agents
  // plus anyone holding a running job), agents waiting on a limit to reset, and the rest.
  readonly property var constanceGroups: {
    var me = null, ready = [], waiting = [], cant = []
    var list = root.constance.agents || []
    for (var i = 0; i < list.length; i++) {
      var a = list[i]
      if (a.reason === "not installed") continue
      if (a.id === "claude") { me = a; continue }
      if (root.constanceJobOf(a.id) || a.available) {
        var rows = root.constanceCopyRows(a)
        if (rows.length) { for (var k = 0; k < rows.length; k++) ready.push(rows[k]) }
        else ready.push(a)
      }
      else if (/of a limit|hit its limit/.test(String(a.reason))) waiting.push(a)
      else cant.push(a)
    }
    return { me: me, ready: ready, waiting: waiting, cant: cant }
  }
  property bool constanceCantOpen: false   // "Can't use" starts collapsed with a count

  // ---- The at-a-glance board (bin/constance-board.mjs, constance-checklist.mjs, constance-goalqueue.mjs):
  // the checklist, the goal queue, one card per job, the Now line, history, and the log folded away.
  readonly property var constanceBoard: constance.board || ({ checklist: { items: [], done: 0, total: 0, line: "" }, cards: [], now: "", history: [], goalQueue: { goals: [], paused: "" } })
  // The stage bar and Rev Meter (bin/constance-meters.mjs, spread into board by
  // constance-board.mjs meters()): null on an older payload — the bar falls back
  // to the checklist fraction and the Rev Meter hides itself.
  readonly property var constanceStage: constanceBoard.stage || null
  readonly property var constanceRev: constanceBoard.rev || null
  readonly property real constanceRevNeedle: {
    var n = root.constanceRev ? Number(root.constanceRev.needle) : NaN
    return isFinite(n) ? Math.max(0, Math.min(1, n)) : 0
  }
  // The lead's share of this goal's tokens (board.rev.share, bin/constance-meters.mjs):
  // a real 0..1 fraction, NaN when there is no reading — the underline and its caption hide.
  readonly property real constanceRevShare: {
    var s = root.constanceRev ? Number(root.constanceRev.share) : NaN
    return isFinite(s) && s >= 0 && s <= 1 ? s : NaN
  }
  // Grade always; the score only when the meter could measure it (never null shown).
  readonly property string constanceRevCaption: {
    var r = root.constanceRev
    if (!r) return ""
    var g = String(r.grade || "")
    var s = r.score
    return g + ((typeof s === "number" && isFinite(s)) ? " · score " + Number(s).toFixed(2) : "")
  }
  readonly property var constanceGoalQueue: constanceBoard.goalQueue || ({ goals: [], paused: "" })
  // Scorecard: per-agent reviewed-job stats and the "use it or lose it" spare line (absent on older data).
  readonly property var constanceScorecard: constanceBoard.scorecard || ({ rows: [], spareOn: true, spare: "" })
  readonly property bool constanceSpareOn: root.userSettings.constanceUseItOrLoseIt !== undefined
    ? root.userSettings.constanceUseItOrLoseIt !== false : root.setting("constanceUseItOrLoseIt", true) !== false
  // ---- The header tiles and the Milk Opus slider (top of her screen). Every field is read
  // with a fallback: an older status payload simply shows "—" or the setting's own value.
  readonly property int constanceChecklistDone: Number(constanceBoard.checklist && constanceBoard.checklist.done) || 0
  readonly property int constanceChecklistTotal: Number(constanceBoard.checklist && constanceBoard.checklist.total) || 0
  readonly property int constanceRunningCount: {
    var n = 0, js = constance.jobs || []
    for (var i = 0; i < js.length; i++) if (js[i] && js[i].status === "running") n++
    return n
  }
  // Her Claude "Session" window used, as a 0..1 fraction; -1 when pace reports none.
  readonly property real constanceSessionUsed: {
    var ws = (constance.pace && constance.pace.windows) || []
    for (var i = 0; i < ws.length; i++) {
      var w = ws[i]
      if (w && w.title === "Session" && isFinite(Number(w.used))) return Number(w.used)
    }
    return -1
  }
  // Free-worker tokens per 1% of her session (status.leverage, bin/constance-leverage.mjs):
  // null until enough of her session is spent to measure.
  readonly property var constanceLeverage: constance.leverage || null
  readonly property string constancePerPctText: {
    var l = root.constanceLeverage, p = l ? Number(l.perPct) : NaN
    return isFinite(p) ? root.fmtTokens(p) : "—"
  }
  readonly property color constancePerPctColor: {
    var l = root.constanceLeverage
    if (!l || !isFinite(Number(l.perPct))) return root.dim
    return Number(l.vsTarget) >= 1 ? root.green : root.amber
  }
  // The big leverage tile under Now: free-worker tokens per 1% of her session,
  // colored against the 10M target (green >= 10M, amber >= 5M, red below; gray "—" until measurable).
  readonly property string constanceLeverageTileText: {
    var p = root.constanceLeverage ? Number(root.constanceLeverage.perPct) : NaN
    return isFinite(p) ? root.fmtTokens(p) : "—"
  }
  readonly property color constanceLeverageTileColor: {
    var p = root.constanceLeverage ? Number(root.constanceLeverage.perPct) : NaN
    if (!isFinite(p)) return root.dim
    if (p >= 10e6) return root.green
    if (p >= 5e6) return root.amber
    return root.red
  }
  // The Milk Opus slider (settings.json constanceMilk, 0..100 snapping to the five
  // steps 0/25/50/75/100; bin/constance-milk.mjs): status.milk wins when the payload
  // carries it, else the saved setting, else the default 25.
  readonly property int constanceMilk: {
    var m = constance.milk
    var v = m && isFinite(Number(m.value)) ? Number(m.value)
      : (root.userSettings.constanceMilk !== undefined ? Number(root.userSettings.constanceMilk) : Number(root.setting("constanceMilk", 25)))
    return isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 25
  }
  readonly property string constanceMilkBand: {
    var b = constance.milk && constance.milk.band ? String(constance.milk.band) : ""
    if (b !== "") return b
    var v = root.constanceMilk
    return v <= 33 ? "milk" : (v <= 66 ? "balanced" : "quality")
  }
  // The five steps the knob snaps to (bin/constance-milk.mjs MILK_STEPS): the status
  // payload's list wins when it carries one, else the same five copied here so the
  // step caption still works before the first status arrives.
  readonly property var constanceMilkSteps: (constance.milk && constance.milk.steps && constance.milk.steps.length)
    ? constance.milk.steps
    : [
        { name: "Max delegation", value: 0, description: "free agents do nearly everything; she only plans and checks reports" },
        { name: "Lean", value: 25, description: "she reads the reports closely and plans once up front" },
        { name: "Balanced", value: 50, description: "she skims the diffs of risky files and re-checks the plan between waves" },
        { name: "Thorough", value: 75, description: "she reads every diff, re-plans each wave and may edit the hard parts herself" },
        { name: "Max lead", value: 100, description: "she plans carefully, re-plans after each wave and reads every diff" }
      ]
  // The step a slider value belongs to: nearest step wins, a tie goes to the lower one.
  function constanceMilkStepAt(v) {
    var steps = root.constanceMilkSteps
    if (!steps || !steps.length) return null
    var n = Math.max(0, Math.min(100, Math.round(Number(v) || 0))), best = steps[0]
    for (var i = 0; i < steps.length; i++) {
      var s = steps[i]
      if (Math.abs(Number(s.value) - n) < Math.abs(Number(best.value) - n)) best = s
    }
    return best
  }
  // The step under the knob: the pending drag value while moving, else the saved one.
  readonly property var constanceMilkStep: root.constanceMilkStepAt(constancePanel.milkArea.pending >= 0 ? constancePanel.milkArea.pending : root.constanceMilk)
  readonly property string constanceMilkStepText: {
    var s = root.constanceMilkStep
    if (!s) return ""
    var d = s.description === undefined || s.description === null ? "" : " — " + String(s.description)
    return String(s.name || "") + d
  }
  // The Brain picker (settings.json constanceBrain, "claude", "antigravity", "grok", "codex" or
  // "copilot"): which agent's model she thinks with. status.brain reports the live pick; every
  // field is optional, and
  // ok === false means the wanted brain can't run, with why saying so in one calm line.
  readonly property string constanceBrain: root.userSettings.constanceBrain !== undefined
    ? String(root.userSettings.constanceBrain) : String(root.setting("constanceBrain", "claude"))
  readonly property var constanceBrainInfo: constance.brain && typeof constance.brain === "object" ? constance.brain : null
  readonly property string constanceBrainCaption: {
    var b = root.constanceBrainInfo
    if (!b) return ""
    if (b.ok === false) return b.why === undefined || b.why === null ? "" : String(b.why)
    if (b.model) {
      var n = b.name === undefined || b.name === null || b.name === "" ? "" : String(b.name) + " · "
      return "Runs on " + n + String(b.model)
    }
    return ""
  }
  // The slider's lead-in: the brain's own milkLabel when status.brain carries one, else text: "Lead Chef intensity".
  readonly property string constanceMilkLabel: (constance.brain && constance.brain.milkLabel) || "Lead Chef intensity"
  // The lead's own name and exact model (status.brain), e.g. "Lead: Claude Code · opus".
  // Hidden when either is missing — never a placeholder.
  readonly property string constanceLeadCaption: {
    var b = root.constanceBrainInfo
    if (!b) return ""
    var n = b.name === undefined || b.name === null || b.name === "" ? "" : String(b.name)
    var m = b.model === undefined || b.model === null || b.model === "" ? "" : String(b.model)
    return n === "" || m === "" ? "" : "Lead: " + n + " · " + m
  }
  // The weekly pace wire (status.board.week, bin/constance-weekwire.mjs): where the week
  // stands against the even spread, and the drifted intensity she runs on — the Milk Opus
  // slider stays the setting it drifts from. Null without a weekly reading; the line hides.
  readonly property var constanceWeek: constanceBoard.week || null
  readonly property string constanceWeekText: {
    var w = root.constanceWeek
    if (!w) return ""
    var pct = function (f) { var n = Math.round(Number(f) * 100); return isFinite(n) ? String(n) : "—" }
    var eff = isFinite(Number(w.effective)) ? String(Math.round(Number(w.effective))) : "—"
    var s = "Week: " + String(w.pace || "") + " · used " + pct(w.used) + "% vs " + pct(w.expected) + "% expected · intensity " + eff + " (" + String(w.driftText || "") + ")"
    if (Number(w.lanes) > 1) s += " · " + Number(w.lanes) + " lead lanes"
    return s
  }
  // Live clock for running cards' elapsed time (ticks only while her screen is open).
  property real constanceNow: Date.now()
}
