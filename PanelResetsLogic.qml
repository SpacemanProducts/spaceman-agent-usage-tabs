import QtQuick
import "chip-meters.js" as ChipMeters
import "fixes.js" as Fixes

// Resets/celebration and selection logic, extracted verbatim from Panel.qml
// lines 321-503: the selection state (selectedId, selectedIndex, agent,
// selectIndex), the reset-flash state (nowMs, flashMs, flashNow, testResets,
// resetTimeOf, isFlashing, anyFlashing, expire-facing helpers), the test-kind
// state (testKinds, resetKindOf, magnitudeForWindow, magnitudeOf), the
// Antigravity surprise celebration (checkAntigravitySurprise,
// playAntigravitySurprise), the Test reset buttons (testButtons, pressTest,
// fireTest), the Models section rows (showUnusedModels, modelsExpanded,
// modelsCollapsedCount, allModelRows, modelRowsFor, removingText), the gray-tab
// reason/fix helpers (grayReason, grayFix, runFix) and clamp. `root` is the
// Panel; every Panel member this block does not own is reached as root.*
// (agents, rawAgents, settingsOpen, welcomeOpen, weeklyOpen, autoOpened,
// opened, open(), autoCloseTimer, leaveSubView(), close(), resetSound,
// playTest(), surpriseStateWriter, testNotifier, antigravitySurpriseState,
// detectedSurpriseAt, detectedSurpriseWhileOpen, pluginDir, userSettings,
// setting(), bar). The JS imports are the same ones Panel.qml uses, under the
// same names.
Item {
  id: resetsLogic

  required property var root

  property string selectedId: ""
  property bool daysOpen: false
  property double nowMs: Date.now()
  // A chip flashes green for 10 s after the collector records a reset for it.
  readonly property int flashMs: 10000
  property double flashNow: Date.now()
  // A test celebration (the gear's button) is local to the panel: it never
  // touches the collector's data.
  property var testResets: ({})
  function resetTimeOf(a) { return a ? Math.max(Number(a.resetAt || 0), Number(testResets[a.id] || 0)) : 0 }
  function isFlashing(a) { return !!a && resetTimeOf(a) > 0 && flashNow - resetTimeOf(a) < flashMs }
  // A test can fire either kind: "scheduled" (the normal 5-hour/weekly reset) or
  // "surprise" (an unscheduled early reset). Each has its own look, sound and text.
  property var testKinds: ({})
  function resetKindOf(a) {
    if (!a) return "scheduled"
    var t = testKinds[a.id]
    if (t && t.at >= Number(a.resetAt || 0)) return t.kind
    return a.resetKind || "scheduled"
  }
  // Fires the whole celebration on one agent's chip: confetti and the flash
  // (animation switch), the sound (sound switch), and a notification.
  // How big a window's celebration is: a session (or daily) reset is the baseline, a
  // weekly one a bit bigger, a monthly one bigger still (the bigger the window, the bigger the win).
  function magnitudeForWindow(win) { return win === "monthly" ? 1.5 : win === "weekly" ? 1.25 : 1 }
  function magnitudeOf(a) {
    if (!a) return 1
    var t = testKinds[a.id]
    if (t && t.at >= Number(a.resetAt || 0)) return t.magnitude
    return Number(a.resetMagnitude || 1)
  }
  function checkAntigravitySurprise() {
    var s = root.antigravitySurpriseState
    if (!s || Number(s.at) <= 0 || Number(s.playedAt) === Number(s.at)) return
    if (Number(s.clickedAt) === Number(s.at)) {
      playAntigravitySurprise(Number(s.at), true)
      return
    }
    if (root.detectedSurpriseAt === Number(s.at) && root.detectedSurpriseWhileOpen)
      playAntigravitySurprise(Number(s.at), false)
  }
  function playAntigravitySurprise(at, fromClick) {
    var s = root.antigravitySurpriseState
    if (!s || Number(s.at) !== at || Number(s.playedAt) === at) return
    if (!fromClick && (!root.opened || root.detectedSurpriseAt !== at || !root.detectedSurpriseWhileOpen)) return
    selectedId = "antigravity"
    daysOpen = false; modelsExpanded = false; root.settingsOpen = false; root.welcomeOpen = false; root.weeklyOpen = false
    if (fromClick && !root.opened) {
      root.autoOpened = true
      root.open()
      root.autoCloseTimer.restart()
    }
    var agent = null
    for (var i = 0; i < root.rawAgents.length; i++) if (root.rawAgents[i].id === "antigravity") agent = root.rawAgents[i]
    var now = Date.now()
    flashNow = now
    var times = Object.assign({}, testResets); times.antigravity = now; testResets = times
    var kinds = Object.assign({}, testKinds)
    kinds.antigravity = { at: now, kind: "surprise", magnitude: Number(agent && agent.resetMagnitude) || 1 }
    testKinds = kinds
    var updated = Object.assign({}, s); updated.playedAt = at; root.antigravitySurpriseState = updated
    root.surpriseStateWriter.command = ["node", root.pluginDir + "/bin/antigravity-surprise.mjs", "played", String(at)]
    root.surpriseStateWriter.running = true
    if (root.resetSound) root.playTest("jackpot.wav")
  }
  // A Test reset button: back to the main view first (the celebration plays on the chips), then
  // fire it on the next frame so the whole animation is visible.
  readonly property var testButtons: [
    { text: "\u25b6  Test session reset", id: "claude", kind: "scheduled", win: "session" },
    { text: "\u25b6  Test weekly reset", id: "claude", kind: "scheduled", win: "weekly" },
    { text: "\u26a1  Test surprise reset", id: "antigravity", kind: "surprise", win: "weekly" }
  ]
  function pressTest(t) {
    root.leaveSubView()
    Qt.callLater(function() { root.fireTest(t.id, t.kind, t.win) })
  }
  function fireTest(id, kind, win) {
    var surprise = kind === "surprise"
    var window = win || "session"
    var target = id
    var found = false
    for (var i = 0; i < root.agents.length; i++) if (root.agents[i].id === id) found = true
    if (!found && agent) target = agent.id           // that tab isn't shown: use the selected tab
    var name = "Agent"
    for (var j = 0; j < root.rawAgents.length; j++) if (root.rawAgents[j].id === target) name = root.rawAgents[j].name
    var now = Date.now()
    var next = Object.assign({}, testResets); next[target] = now
    var kinds = Object.assign({}, testKinds); kinds[target] = { at: now, kind: surprise ? "surprise" : "scheduled", magnitude: magnitudeForWindow(window) }
    flashNow = now
    testKinds = kinds
    testResets = next
    if (root.resetSound) root.playTest(surprise ? "jackpot.wav" : "")
    root.testNotifier.command = ["notify-send", "-a", "Cook Meter", "-t", "8000", "-u", "normal", "-i", "emblem-ok-symbolic",
      "-h", "boolean:suppress-sound:true", "-h", "string:category:presence",
      "-h", "string:image-path:" + root.pluginDir + (surprise ? "/notify/surprise-burst.svg" : "/notify/cash-burst.svg"),
      surprise ? "Antigravity " + window + " reset came early, go cook." : name + " " + window + " reset, go cook.",
      surprise ? "\u26A1 Test: a meter reset before it was due. No announcement found." : "\u{1F4B8} Test celebration"]
    root.testNotifier.running = true
  }
  readonly property bool anyFlashing: {
    for (var i = 0; i < root.rawAgents.length; i++) if (isFlashing(root.rawAgents[i])) return true
    return false
  }
  readonly property int selectedIndex: {
    for (var i = 0; i < root.agents.length; i++) if (root.agents[i].id === selectedId) return i
    return 0
  }
  readonly property var agent: root.agents.length > 0 ? root.agents[selectedIndex] : null

  // Models section rows. The collector builds the full list (live data first,
  // then models.json): state is "used", "zero" (usable, unused) or
  // "unavailable" (the plan can't use it). `showUnusedModels` (alias
  // `showAllClaudeModels`) turns the dimmed rows off, leaving only used ones.
  readonly property bool showUnusedModels: root.userSettings.showUnusedModels !== undefined
    ? root.userSettings.showUnusedModels !== false
    : root.setting("showUnusedModels", root.setting("showAllClaudeModels", true)) !== false
  property bool modelsExpanded: false
  readonly property int modelsCollapsedCount: 8
  function allModelRows(a) {
    var rows = (a && a.models) || []
    return showUnusedModels ? rows : rows.filter(function(m) { return m.state === "used" })
  }
  function modelRowsFor(a) {
    var rows = allModelRows(a)
    return modelsExpanded ? rows : rows.slice(0, modelsCollapsedCount)
  }
  // "removing Dec 14" for a dated notice. Once that date has gone by while the model is still listed, nothing is shown.
  function removingText(r) {
    var v = String((r && r.removing) || "")
    if (v === "") return ""
    var months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"]
    var full = v.match(/^(\d{4})-(\d{2})-(\d{2})$/), month = v.match(/^(\d{4})-(\d{2})$/)
    if (full) {
      // A date that has passed while the model is still in the agent's live list means the date was wrong (removals keep being
      // extended), so no warning is shown: the live list decides, not a date written down in advance.
      var d = new Date(Number(full[1]), Number(full[2]) - 1, Number(full[3]) + 1)
      return d.getTime() < Date.now() ? "" : "removing " + months[Number(full[2]) - 1] + " " + Number(full[3])
    }
    if (month) return "removing " + months[Number(month[2]) - 1]
    return "removing"
  }

  // Why a tab is gray (it has no meter at all): not installed, not signed in, or no usage source.
  // An agent's own status line, when it has one, already says more and wins.
  // Every gray tab gets exactly one short line saying why: these cover every case the lines above don't.
  function grayReason(a) {
    if (!a || ChipMeters.chipMeters(a).session >= 0) return ""
    if (String(a.status || "") !== "" || String(a.cantRead || "") !== "") return ""
    if (a.usageType && String(a.planNote || "") !== "") return ""   // a catalog agent: its tab note already says how it reports usage
    if (a.installed === false) return "Not installed."
    if (a.signedIn === false) return "Not signed in. Sign in with " + (a.cli || a.name) + " to see limits."
    if (a.id === "claude") return "Claude Code didn't report limits this time; retrying on the next refresh."
    if (a.usageType) return a.name + " doesn't report plan limits."
    return "No usage source: " + a.name + " doesn't report limits here."
  }

  // The one-click fix under a gray tab's reason line (Install / Sign in / Add key), or null. See fixes.js.
  function grayFix(a) { return a ? Fixes.fixFor(a, ChipMeters.chipMeters(a).session < 0) : null }
  function runFix(f) {
    if (!f) return
    if (f.url) Qt.openUrlExternally(f.url)
    else if (root.bar && f.cmd) root.bar.run(Fixes.terminalCommand(f.cmd))
    root.close()
  }

  // Highest percent across all of an agent's limit meters; -1 when it has none.
  function fullestMeter(a) {
    var top = -1
    var ls = (a && a.limits) || []
    for (var i = 0; i < ls.length; i++) if (ls[i].percent > top) top = ls[i].percent
    return top
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)) }
  function selectIndex(i) {
    if (root.agents.length === 0) return
    selectedId = root.agents[((i % root.agents.length) + root.agents.length) % root.agents.length].id
    daysOpen = false
    modelsExpanded = false
    root.settingsOpen = false
    root.welcomeOpen = false
    root.weeklyOpen = false
  }
}
