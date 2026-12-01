import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons

// Constance runners and panel helpers, extracted verbatim from Panel.qml lines
// 1044-1376: the live clock and card/job helpers (constanceNow's Timer,
// constanceTook, constanceCardTime, constanceStatusColor, the card-open state,
// openConstanceCard, constanceJobReport and the constanceJobReader Process),
// the goal-queue functions (constanceGoals, constanceTakeOver, constanceWhere,
// submitConstanceGoal, editQueuedGoal, cancelGoalEdit and their Processes),
// the log filter/group state and helpers, the constance.mjs Processes
// (constanceReader, constanceStarter, constanceStopper, constanceAdder,
// constanceRecover, constanceUnreserveRunner) with the refresh Timer, and the shared helpers
// (refreshNow, expireResets, fmtTokens, countdown, resetClock, dayLabel). `root`
// is the Panel; every Panel member this block does not own is reached as root.*.
//
// The caller must pass `root` (required) plus the Panel's component-local id
// this block still names — constancePanel (the goal box's PanelConstance). Ids
// are not reachable as root.*, so it comes in as a property, the same way
// PanelConstance.qml takes keyCatcher/folderBrowser.
//
// The panel-level members (visible, implicitWidth, implicitHeight, the
// onOpenedChanged handler and autoCloseTimer) stay in Panel.qml.
Item {
  id: constanceRunners

  required property var root

  // Panel.qml's component-local id this block still uses (see header).
  property var constancePanel: null

  // Re-export the Process objects: ids are not reachable across a component
  // boundary, and Panel.qml / PanelConstanceState.qml / PanelConstance.qml use them.
  property alias constanceJobReader: constanceJobReader
  property alias constanceTakeoverRunner: constanceTakeoverRunner
  property alias constanceGoalsRunner: constanceGoalsRunner
  property alias constanceReader: constanceReader
  property alias constanceStarter: constanceStarter
  property alias constanceStopper: constanceStopper
  property alias constanceAdder: constanceAdder
  property alias constanceRecover: constanceRecover

  Timer { interval: 1000; running: root.constanceOpen && root.opened; repeat: true; triggeredOnStart: true; onTriggered: root.constanceNow = Date.now() }
  function constanceTook(ms) {
    if (typeof ms !== "number" || !(ms >= 0)) return ""
    var s = Math.round(ms / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24)
    if (d) return d + "d " + (h % 24) + "h"
    if (h) return h + "h " + (m % 60) + "m"
    if (m) return m + "m"
    return s + "s"
  }
  // A card's time: elapsed while running (live), how long it took once over, or how long it has waited.
  function constanceCardTime(c) {
    if (c.status === "running" && c.startedAt) return root.constanceTook(root.constanceNow - c.startedAt)
    if (c.startedAt && c.endedAt) return root.constanceTook(c.endedAt - c.startedAt)
    if ((c.status === "queued" || c.status === "held") && c.createdAt) return "waiting " + root.constanceTook(root.constanceNow - c.createdAt)
    return ""
  }
  function constanceStatusColor(st) {
    if (st === "running") return Color.accent
    if (st === "in review") return root.amber
    if (st === "merged" || st === "done") return root.green
    if (st === "sent back" || st === "conflict" || st === "problem") return root.red
    return root.dim
  }
  // Card / checklist detail: one card open at a time, its full prompt and report fetched on click.
  property var constanceCardOpen: null
  property var constanceJobDetail: null
  function openConstanceCard(id) {
    if (root.constanceCardOpen === id) { root.constanceCardOpen = null; root.constanceJobDetail = null; return }
    root.constanceCardOpen = id; root.constanceJobDetail = null
    if (id === null || id === undefined) return
    constanceJobReader.command = ["node", root.pluginDir + "/bin/constance.mjs", "job", String(id)]
    constanceJobReader.running = true
  }
  function constanceJobReport(d) {
    if (!d) return "Loading…"
    var parts = []
    if (d.summary) parts.push("Report from " + (d.worker || root.constanceAgentName(d.agent)) + ":\n" + d.summary)
    if (d.commit) parts.push("Commit: " + d.commit)
    if (d.reviewNote) parts.push("Her review: " + d.reviewNote)
    if (d.mergeError) parts.push("Merge: " + d.mergeError)
    if (d.heldReason && d.status === "held") parts.push("Held: " + d.heldReason)
    if (!parts.length) parts.push(d.status === "running" ? "No report yet: it is still running." : "No report.")
    return parts.join("\n\n")
  }
  Process {
    id: constanceJobReader
    environment: root.constanceInstanceEnv()
    stdout: StdioCollector {
      onStreamFinished: { try { var d = JSON.parse(String(text || "")); if (d && d.id === root.constanceCardOpen) root.constanceJobDetail = d } catch (e) {} }
    }
  }
  // Goal queue commands (add, rm, edit, move, next). One at a time; any refusal shows as her error line.
  property bool constanceAddingGoal: false   // the goal box while she works: "+ Add a goal"
  property string constanceEditId: ""        // a queued goal being edited in the goal box
  function constanceGoals(args) {
    if (constanceGoalsRunner.running) return
    root.constanceError = ""
    constanceGoalsRunner.command = ["node", root.pluginDir + "/bin/constance.mjs", "goals"].concat(args)
    constanceGoalsRunner.running = true
  }
  // "Give it to Opus" on a running job card: stop its worker and let Opus finish it (constance.mjs takeover).
  function constanceTakeOver(id) {
    if (constanceTakeoverRunner.running) return
    root.constanceError = ""
    constanceTakeoverRunner.command = ["node", root.pluginDir + "/bin/constance.mjs", "takeover", String(id)]
    constanceTakeoverRunner.running = true
  }
  Process {
    id: constanceTakeoverRunner
    environment: root.constanceInstanceEnv()
    stderr: StdioCollector { id: constanceTakeoverErr }
    onExited: function(code) {
      if (code !== 0) root.constanceError = String(constanceTakeoverErr.text).trim() || ("That didn't work (exit " + code + ").")
      root.refreshConstance()
    }
  }
  // "Clear stuck" on the JOBS header (PanelConstanceBoard.qml): `unreserve --json` lists the
  // stuck jobs and the files their reservations hold; `unreserve --yes` clears them
  // (constance.mjs unreserve). constanceUnreserveList is the last --json answer normalized to
  // { count, lines }; null means the next chip click lists again.
  property var constanceUnreserveList: null
  function constanceUnreserve(args) {
    if (constanceUnreserveRunner.running) return
    root.constanceError = ""
    constanceUnreserveRunner.command = ["node", root.pluginDir + "/bin/constance.mjs", "unreserve"].concat(args)
    constanceUnreserveRunner.running = true
  }
  // The --json shape is new, so accept the shapes it may take and normalize to { count, lines }:
  // count is how many stuck reservations `unreserve --yes` would clear, lines is one per job
  // with the files it holds.
  function constanceUnreserveSummary(d) {
    var jobs = Array.isArray(d) ? d : (d && typeof d === "object" ? (d.jobs || d.items || d.stuck || d.reservations || []) : [])
    var lines = [], count = 0
    for (var i = 0; i < jobs.length; i++) {
      var j = jobs[i]
      if (typeof j === "string") { lines.push(j); count++; continue }
      if (!j || typeof j !== "object") continue
      var id = j.id !== undefined && j.id !== null ? j.id : j.job
      var files = Array.isArray(j.files) ? j.files : (Array.isArray(j.paths) ? j.paths : [])
      lines.push((id !== undefined && id !== null ? "#" + String(id) : String(j.title || j.task || j.name || "a stuck job"))
        + (files.length ? ": " + files.map(String).join(", ") : ""))
      count++
    }
    if (!lines.length && d && typeof d === "object" && Array.isArray(d.files)) {
      for (var k = 0; k < d.files.length; k++) { lines.push(String(d.files[k])); count++ }
    }
    if (d && typeof d === "object" && typeof d.count === "number" && isFinite(d.count)) count = d.count
    if (count > 0 && !lines.length) lines.push(count + (count === 1 ? " stuck reservation" : " stuck reservations"))
    return { count: count, lines: lines }
  }
  Process {
    id: constanceUnreserveRunner
    environment: root.constanceInstanceEnv()
    property int lastExit: -1
    stderr: StdioCollector { id: constanceUnreserveErr }
    stdout: StdioCollector {
      onStreamFinished: {
        // Only a clean (or not-yet-known) exit may set the list; a nonzero exit nulls it in
        // onExited whichever order the stream and exit signals arrive in.
        if (constanceUnreserveRunner.lastExit !== 0 && constanceUnreserveRunner.lastExit !== -1) return
        if (constanceUnreserveRunner.command.indexOf("--json") < 0) return
        try {
          constanceRunners.constanceUnreserveList = constanceRunners.constanceUnreserveSummary(JSON.parse(String(text || "")))
        } catch (e) {
          root.constanceError = "unreserve --json didn't return JSON."
          constanceRunners.constanceUnreserveList = null
        }
      }
    }
    onRunningChanged: if (running) lastExit = -1
    onExited: function(code) {
      lastExit = code
      if (code !== 0) {
        root.constanceError = String(constanceUnreserveErr.text).trim() || ("That didn't work (exit " + code + ").")
        if (command.indexOf("--json") >= 0) constanceRunners.constanceUnreserveList = null
      } else if (command.indexOf("--yes") >= 0) {
        constanceRunners.constanceUnreserveList = null
      }
      root.refreshConstance()
    }
  }
  // The owner's queue pause (goal-queue.json ownerPaused): the current goal runs on, no queued goal starts.
  readonly property bool constanceQueueHeld: root.constanceGoalQueue.ownerPaused === true
  function constanceWhere() { return root.squadNewName !== "" ? ["--new", root.squadNewName] : ["--dir", root.squadRepo !== "" ? root.squadRepo : root.home] }
  // The goal box's button: start now when she's free, queue it while she works, or save an edit.
  function submitConstanceGoal() {
    var text = String(constancePanel.goalArea.text || "").trim()
    if (text === "") return
    if (root.constanceEditId !== "") { root.constanceGoals(["edit", root.constanceEditId, "--goal", text].concat(root.constanceWhere())); return }
    if (root.constanceActive || (root.constanceQueueHeld && root.constanceAddingGoal)) { root.constanceGoals(["add", "--goal", text].concat(root.constanceWhere())); return }
    root.startConstance(text)
  }
  function editQueuedGoal(g) {
    root.constanceEditId = g.id
    root.constanceAddingGoal = true
    constancePanel.goalArea.text = g.text
    root.squadNewName = ""; root.squadRepo = g.dir
  }
  function cancelGoalEdit() { root.constanceEditId = ""; root.constanceAddingGoal = false; constancePanel.goalArea.text = "" }
  Process {
    id: constanceGoalsRunner
    environment: root.constanceInstanceEnv()
    stderr: StdioCollector { id: constanceGoalsErr }
    onExited: function(code) {
      if (code !== 0) root.constanceError = String(constanceGoalsErr.text).trim() || ("That didn't work (exit " + code + ").")
      else {
        var sub = constanceGoalsRunner.command[3]
        if (sub === "add" || sub === "edit") { constancePanel.goalArea.text = ""; root.constanceEditId = ""; root.constanceAddingGoal = false }
      }
      root.refreshConstance()
    }
  }
  // The raw log: folded away by default, filtered by job, worker and kind.
  property bool constanceLogOpen: false
  property bool constanceJobsCollapsed: false   // the JOBS board folds to its header (with the count) until asked
  property string constanceLogJob: ""
  property string constanceLogWorker: ""
  property string constanceLogKind: ""
  // Group-by for the log ("", "job", "worker" or "kind"; "" is the flat list). A group's
  // folded state lives here, keyed "<mode>:<value>", so switching modes keeps each its own.
  property string constanceLogGroup: ""
  property var constanceLogCollapsed: ({})
  property bool constanceHistoryAll: false
  function constanceLogWho(e) { return e.agent ? (e.worker || root.constanceAgentName(e.agent)) : "" }
  readonly property var constanceLogFilters: {
    var jobs = [], workers = [], kinds = [], log = root.constance.log || []
    for (var i = 0; i < log.length; i++) {
      var e = log[i]
      if (e.job !== undefined && e.job !== null && jobs.indexOf(String(e.job)) < 0) jobs.push(String(e.job))
      var w = root.constanceLogWho(e)
      if (w && workers.indexOf(w) < 0) workers.push(w)
      if (e.kind && kinds.indexOf(e.kind) < 0) kinds.push(e.kind)
    }
    jobs.sort(function(a, b) { return Number(a) - Number(b) }); workers.sort(); kinds.sort()
    return { jobs: jobs, workers: workers, kinds: kinds }
  }
  readonly property var constanceLogShown: {
    var out = [], log = root.constance.log || []
    for (var i = log.length - 1; i >= 0 && out.length < 40; i--) {
      var e = log[i]
      if (root.constanceLogJob !== "" && String(e.job) !== root.constanceLogJob) continue
      if (root.constanceLogWorker !== "" && root.constanceLogWho(e) !== root.constanceLogWorker) continue
      if (root.constanceLogKind !== "" && e.kind !== root.constanceLogKind) continue
      out.push(e)
    }
    return out
  }
  // The group an entry falls in for the picked group-by: "<mode>:<value>" as the key,
  // the bare value as what the header shows ("" reads as "none").
  function constanceLogGroupOf(e) {
    var mode = root.constanceLogGroup
    if (mode === "job") return "job:" + (e.job === undefined || e.job === null ? "" : "#" + String(e.job))
    if (mode === "worker") return "worker:" + root.constanceLogWho(e)
    if (mode === "kind") return "kind:" + String(e.kind || "")
    return ""
  }
  // The filtered lines split into one group per distinct value, in the order they appear
  // (newest first, like the flat list).
  readonly property var constanceLogGroups: {
    var out = [], shown = root.constanceLogShown
    if (root.constanceLogGroup === "") return out
    var byKey = {}
    for (var i = 0; i < shown.length; i++) {
      var e = shown[i], key = root.constanceLogGroupOf(e), g = byKey[key]
      if (!g) {
        var v = key.slice(root.constanceLogGroup.length + 1)
        g = { key: key, label: v === "" ? "none" : v, entries: [] }
        byKey[key] = g; out.push(g)
      }
      g.entries.push(e)
    }
    return out
  }
  function toggleConstanceLogGroup(key) {
    var c = Object.assign({}, root.constanceLogCollapsed)
    c[key] = !c[key]
    root.constanceLogCollapsed = c
  }
  // One entry as `constance.mjs log` prints it (bin/constance-logtext.mjs entryText), so a
  // group's Copy all matches the big Copy all's text format.
  function constanceLogEntryText(e) {
    var pad = function(n) { n = Number(n); return (n < 10 ? "0" : "") + n }
    var d = new Date(Number(e.at) || 0)
    var stamp = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes())
    var who = e.agent ? (e.worker || root.constanceAgentName(e.agent)) + (e.account ? " (" + e.account + ")" : "") : ""
    var head = { goal: "Goal", handoff: "Job " + e.job + " → " + who, practice: "Practice job " + e.job + " → " + who + (e.reason ? " (" + e.reason + ")" : ""),
                 returned: "Job " + e.job + " back from " + who, held: "Job " + e.job + " → " + who + " (held)", model: "Model",
                 review: "Job " + e.job + (e.verdict === "accept" ? " accepted" : " sent back"), report: "Report", paused: "Paused",
                 signal: "Signal", queue: "Queue", lesson: "Lesson",
                 resumed: "Resumed", stopped: "Stopped", failed: "Failed", note: "Note" }[e.kind] || e.kind || "Entry"
    var line = stamp + "  " + head + (e.text ? ": " + e.text : "")
    if (e.kind === "practice" && e.worktree) line += "\n(a real run works in " + e.worktree + " on " + (e.branch || "its own branch") + ")"
    if (e.prompt) line += "\n" + String(e.prompt)
    return line
  }
  // A group's Copy all: just its lines, oldest first like the whole-log copy.
  function copyConstanceLogGroup(g) {
    var parts = []
    for (var i = (g.entries || []).length - 1; i >= 0; i--) parts.push(root.constanceLogEntryText(g.entries[i]))
    root.copyText(parts.join("\n\n") + "\n")
  }
  function constanceHistoryLine(h) {
    var when = h.startedAt ? Qt.formatDateTime(new Date(Number(h.startedAt)), "MMM d, h:mm AP") : ""
    var parts = [when, h.outcome || "", (h.jobs || 0) + (h.jobs === 1 ? " job" : " jobs") + (h.merged ? " (" + h.merged + " merged)" : "")]
    if (h.itemsTotal > 1) parts.push(h.itemsDone + " of " + h.itemsTotal + " items")
    if (h.tokensText) parts.push(h.tokensText + " tokens")
    if (h.took !== null && h.took !== undefined) parts.push(root.constanceTook(h.took))
    if (h.practice) parts.push("practice")
    return parts.filter(function(p) { return p !== "" }).join(" · ")
  }
  // One calm line when `constance.mjs status` fails: the last good board stays
  // up and this says why nothing new arrived. "" after the next good read.
  property string constanceReadError: ""
  Process {
    id: constanceReader
    // The instance this run started with: the switcher can move while status is
    // still running, and that run's result belongs to the old instance.
    property int startedInstance: -1
    // A run counts as read only once both its exit code and its stdout parse are in.
    property int lastExit: -1
    property bool lastStdoutDone: false
    property bool lastStdoutBad: false
    command: ["node", root.pluginDir + "/bin/constance.mjs", "status"]
    environment: root.constanceInstanceEnv()
    stderr: StdioCollector { id: constanceReaderErr }
    onRunningChanged: if (running) { startedInstance = root.constanceInstance; lastExit = -1; lastStdoutDone = false; lastStdoutBad = false }
    onExited: function(code) {
      lastExit = code
      if (startedInstance !== root.constanceInstance) { root.refreshConstance(); return }
      constanceReader.constanceFinishRead()
    }
    function constanceFinishRead() {
      if (startedInstance !== root.constanceInstance) return
      if (lastExit === -1 || !lastStdoutDone) return
      if (lastExit === 0 && !lastStdoutBad) { constanceRunners.constanceReadError = ""; return }
      var first = String(constanceReaderErr.text || "").split("\n")[0].trim().slice(0, 120)
      constanceRunners.constanceReadError = first !== "" ? "Constance status didn't load: " + first
                                                         : "Constance status didn't load (exit " + lastExit + ")."
    }
    stdout: StdioCollector {
      onStreamFinished: {
        var ok = false
        try {
          var d = JSON.parse(String(text || ""))
          if (d && typeof d === "object") {
            ok = true
            if (constanceReader.startedInstance === root.constanceInstance) root.constance = d
          }
        } catch (e) {}
        constanceReader.lastStdoutDone = true
        constanceReader.lastStdoutBad = !ok
        constanceReader.constanceFinishRead()
      }
    }
  }
  Process {
    id: constanceStarter
    running: false
    environment: root.constanceInstanceEnv()
    stderr: StdioCollector { id: constanceStarterErr }
    onExited: function(code) {
      if (code !== 0) root.constanceError = String(constanceStarterErr.text).trim() || ("Constance couldn't start (exit " + code + ").")
      else constancePanel.goalArea.text = ""
      root.refreshConstance()
    }
  }
  Process {
    id: constanceStopper
    command: ["node", root.pluginDir + "/bin/constance.mjs", "stop"]
    environment: root.constanceInstanceEnv()
    running: false
    onExited: root.refreshConstance()
  }
  Process {
    id: constanceAdder
    running: false
    onExited: root.refreshConstance()
  }
  // At load (a shell restart): if she was on a goal and her driver isn't running, pick it back up.
  // Every instance gets its own recover with its own CONSTANCE_INSTANCE: A always (as before, its
  // run creates the state dir), B and C only when their -b/-c state dir already exists — running
  // recover for a missing dir would create it and conjure an idle instance that was never used.
  Process {
    id: constanceRecover
    command: ["bash", "-c", 'base="${XDG_STATE_HOME:-$HOME/.local/state}/omarchy/agent-usage-tabs/constance"; env -u CONSTANCE_INSTANCE node "$1" recover; for id in B C; do d="$base-$(printf "%s" "$id" | tr "[:upper:]" "[:lower:]")"; [ -d "$d" ] && env CONSTANCE_INSTANCE="$id" node "$1" recover; done', "constance-recover", root.pluginDir + "/bin/constance.mjs"]
    environment: root.constanceInstanceEnv()
    running: true
  }
  Timer { interval: 3000; running: root.constanceOpen && root.opened; repeat: true; triggeredOnStart: true; onTriggered: root.refreshConstance() }

  function refreshNow() { if (!root.collector.running) root.collector.running = true }
  // A window whose reset time has passed is reset: 0%, no hit, no red, until fresh data arrives
  // (bin/expire-resets.mjs does the same in the collector). Then fetch that fresh data.
  function expireResets() {
    var now = Date.now(), changed = false
    function fix(ls) {
      return (ls || []).map(function(l) {
        var t = new Date(String((l && l.resetsAt) || "")).getTime()
        if (!isFinite(t) || t > now || !(Number(l.percent) > 0)) return l
        changed = true
        var c = Object.assign({}, l); delete c.hitAt
        c.percent = 0; c.resetsAt = ""; c.note = "Reset, waiting for fresh data."
        return c
      })
    }
    var next = root.rawAgents.map(function(a) {
      var b = Object.assign({}, a); b.limits = fix(a.limits)
      if (a.accounts) b.accounts = a.accounts.map(function(x) { var y = Object.assign({}, x); y.limits = fix(x.limits); return y })
      return b
    })
    if (changed) { root.rawAgents = next; refreshNow() }
  }

  function fmtTokens(n) {
    n = Number(n) || 0
    if (n >= 1e9) return (n / 1e9).toFixed(1) + "B"
    if (n >= 1e6) return (n / 1e6).toFixed(1) + "M"
    if (n >= 1e3) return (n / 1e3).toFixed(1) + "K"
    return String(Math.round(n))
  }
  function countdown(resetsAt) {
    var ms = new Date(String(resetsAt || "")).getTime()
    if (!isFinite(ms)) return ""
    ms -= root.nowMs
    if (!(ms > 0)) return "resets now"
    var m = Math.floor(ms / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24)
    if (d > 0) return "resets in " + d + "d " + (h % 24) + "h"
    if (h > 0) return "resets in " + h + "h " + (m % 60) + "m"
    return "resets in " + Math.max(1, m) + "m"
  }
  // "Tue Nov 25, 6:00 AM" in local time; empty when there is no reset time.
  function resetClock(resetsAt) {
    var d = new Date(String(resetsAt || ""))
    return isNaN(d.getTime()) ? "" : Qt.formatDateTime(d, "ddd MMM d, h:mm AP")
  }
  function dayLabel(date, isToday) {
    if (isToday) return "Today"
    var p = new Date(date + "T00:00:00")
    return isNaN(p.getTime()) ? date : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][p.getDay()]
  }

}
