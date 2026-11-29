import QtQuick
import QtQuick.Controls
import Quickshell
import Quickshell.Io
import Quickshell.Wayland
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "chip-meters.js" as ChipMeters
import "tab-order.js" as TabOrder
import "fixes.js" as Fixes
import "usage-colors.js" as UsageColors
import "constance-last-goal.js" as LastGoal
import "panel/constance"
import "panel/widgets"

// Cook Meter (plugin id spaceman.agent-usage-tabs). Display only: bin/collect.mjs writes data.json, this file
// watches it. Written from scratch; shares no code or state with other plugins.
Panel {
  id: root
  moduleName: "spaceman.agent-usage-tabs"
  ipcTarget: "spaceman.agent-usage-tabs"
  manageIpc: false
  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  // Everything follows the active Omarchy theme live: text, background and border come from the
  // theme's popup colors, icons from its accent, meter colors from usage-colors.js palettes that
  // adapt to each surface. The only fixed colors left are the celebration palettes below, which
  // have a dark-background and a light-background variant.
  readonly property color foreground: Color.popups.text
  readonly property color panelBackground: Color.popups.background
  // Secondary text: the text color pulled toward the background (works on dark and light themes).
  readonly property color dim: Qt.tint(foreground, Qt.rgba(panelBackground.r, panelBackground.g, panelBackground.b, 0.4))
  readonly property color track: Style.selectedFillFor(foreground, Color.accent)
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family
  function safeTooltipText(value) {
    return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  }
  function pluginText(key) { return strings.t(key) }

  // Meter colors: green < 60%, amber 60-85%, red > 85%. Each surface gets its own
  // palette from usage-colors.js, which picks the bright or deep set for the
  // theme's background and adjusts any color that wouldn't read (>= 4.5:1).
  readonly property var panelUsage: UsageColors.palette(panelBackground, Color.background)
  readonly property var barUsage: UsageColors.palette(Color.bar.background, Color.background)
  readonly property bool lightPanel: panelUsage.light
  readonly property bool lightBar: barUsage.light
  readonly property color green: panelUsage.low
  readonly property color amber: panelUsage.mid
  readonly property color red: panelUsage.high
  function soft(c, a) { return Qt.rgba(c.r, c.g, c.b, a) }
  function meterColorFor(p, pal) { return UsageColors.forLevel(p, pal || panelUsage) }
  function meterColor(p) { return meterColorFor(p, panelUsage) }
  // The 30-day chart's bars take the tab chip's own session-meter color (same tintFor rule).
  function historyBarColor(a) {
    var m = ChipMeters.chipMeters(a)
    var p = m.session >= 0 ? m.session : m.weekly
    if (p < 0) return dim
    return tintFor(p, unsureReason(a) !== "")
  }
  // A reading the collector couldn't confirm is current and complete never shows green: it shows gray
  // ("unsure"). Amber and red still show, since a high reading is a real warning either way.
  readonly property color unsureColor: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.45)
  function tintFor(p, unsure) { return unsure && p < 0.6 ? unsureColor : meterColor(p) }
  // Constance's stage bar (board.stage.hue, bin/constance-meters.mjs): 0 red while
  // preparing, 55 yellow on the checklist, 120 green in review/done. The hue maps
  // onto the same OKLCH usage ramp the meters use: hue 0 -> p 1 (red end),
  // hue 120 -> p 0 (green end).
  function stageColor(hue) {
    var h = Number(hue)
    var p = isFinite(h) ? 1 - Math.min(120, Math.max(0, h)) / 120 : 0
    return UsageColors.gradient(p, panelUsage)
  }
  // The Rev Meter's grade picks the needle color: idle gray, warming amber,
  // cooking green, redline red.
  function revGradeColor(g) {
    return ({ idle: root.dim, "warming up": root.amber, cooking: root.green, redline: root.red })[String(g)] || root.dim
  }
  // The whole file is unsure when the collector hasn't written it for three refreshes.
  property double dataGeneratedAt: 0
  readonly property bool dataStale: dataGeneratedAt > 0 && nowMs - dataGeneratedAt > 3 * Math.max(60, Number(setting("refreshIntervalSec", 300))) * 1000
  function unsureReason(a) {
    if (dataStale) return "Not updated since " + Qt.formatDateTime(new Date(dataGeneratedAt), "h:mm AP") + "; readings may be out of date."
    return a && a.unsure ? String(a.unsure) : ""
  }
  // Celebration colors: bright and white-heavy on dark themes, deeper (no white) on light ones.
  readonly property color gold: lightPanel ? "#b8860b" : "#ffd700"
  // A stuck job card (bin/constance-stuck.mjs): orange, apart from the meters' green/amber/red.
  readonly property color orange: lightPanel ? "#c25400" : "#ff8c1a"
  readonly property var surpriseConfetti: lightPanel
    ? ["#b8860b", "#d70015", "#c25400", "#b8860b", "#1f8a3b", "#008a82", "#0062cc", "#8e3bbf", foreground, "#b8860b"]
    : ["#ffd700", "#ff3b30", "#ff9500", "#ffd700", "#34c759", "#00c7be", "#0a84ff", "#bf5af2", "#ffffff", "#ffd700"]
  readonly property var scheduledConfetti: lightPanel
    ? ["#1b7a31", "#9a5b00", foreground, "#2f9a47", "#b8860b", "#c0262d"]
    : ["#4caf50", "#f2a900", "#ffffff", "#7fdc8a", "#ffd54f", "#e5484d"]
  readonly property var surpriseSparkles: lightPanel ? [foreground, "#b8860b", "#8a6a00"] : ["#ffffff", "#ffd700", "#fff0a0"]
  readonly property var scheduledSparkles: lightPanel ? [foreground, "#9a5b00", "#1b7a31"] : ["#ffffff", "#ffd54f", "#7fdc8a"]

  readonly property string home: Quickshell.env("HOME") || ""
  readonly property string dataPath: (Quickshell.env("XDG_STATE_HOME") || home + "/.local/state") + "/omarchy/agent-usage-tabs/data.json"
  readonly property string antigravitySurprisePath: (Quickshell.env("XDG_STATE_HOME") || home + "/.local/state") + "/omarchy/agent-usage-tabs/antigravity-surprise.json"
  readonly property string pluginDir: String(Qt.resolvedUrl(".")).replace(/^file:\/\//, "").replace(/\/$/, "")

  property var rawAgents: []
  // The collector's top-level `weekly` summary (bin/weekly-summary.mjs), shown by the Week view.
  property var weekly: ({})
  // The panel's own settings.json (written by the gear switches) overrides the
  // matching shell.json setting. Missing -> the shell.json value -> the default.
  property var userSettings: ({})
  readonly property bool hideUninstalled: userSettings.hideUninstalledAgents !== undefined
    ? userSettings.hideUninstalledAgents !== false : root.setting("hideUninstalledAgents", true) !== false
  readonly property var hiddenAgents: Array.isArray(userSettings.hiddenAgents) ? userSettings.hiddenAgents : []
  property bool settingsOpen: false
  property bool weeklyOpen: false
  property string pluginVersion: ""
  readonly property bool autoOpenOnReset: userSettings.autoOpenOnReset !== undefined
    ? userSettings.autoOpenOnReset !== false : root.setting("autoOpenOnReset", true) !== false
  // True while the panel is open because of a reset (not because the user opened
  // it): it takes no keyboard focus and closes itself after ~5 s.
  property bool autoOpened: false
  property var lastResetSeen: ({})
  property bool resetsPrimed: false
  property var antigravitySurpriseState: null
  property double detectedSurpriseAt: 0
  property bool detectedSurpriseWhileOpen: false
  // Opens the panel on this agent's tab for a reset, without stealing focus.
  // If the user already has the panel open, it only switches to that tab.
  function autoCelebrate(id) {
    if (!autoOpenOnReset) return
    var shown = false
    for (var i = 0; i < agents.length; i++) if (agents[i].id === id) shown = true
    if (!shown) return                               // that tab is hidden: respect it
    selectedId = id; daysOpen = false; modelsExpanded = false; settingsOpen = false; welcomeOpen = false; weeklyOpen = false
    if (opened) return                               // the user's own panel: leave it open
    autoOpened = true
    open()
    autoCloseTimer.restart()
  }
  readonly property bool resetSound: userSettings.resetSound !== undefined
    ? userSettings.resetSound !== false : root.setting("resetSound", true) !== false
  readonly property int resetVolume: {
    var v = userSettings.resetVolume !== undefined ? Number(userSettings.resetVolume) : Number(root.setting("resetVolume", 60))
    return isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 60
  }
  // Handoff notes: not decided yet (undefined) = ask the first time; true = write them; false = never.
  readonly property bool handoffNote: userSettings.handoffNote === true
  readonly property bool handoffUndecided: userSettings.handoffNote === undefined
  property var handoffPending: null
  FileView {
    path: (Quickshell.env("XDG_STATE_HOME") || root.home + "/.local/state") + "/omarchy/agent-usage-tabs/handoff-pending.json"
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: { try { root.handoffPending = JSON.parse(String(text() || "")) } catch (e) { root.handoffPending = null } }
    onLoadFailed: root.handoffPending = null
  }
  Process { id: handoffAnswerer; running: false }
  // Allow / Not now / Never: the collector wrote nothing; this answers its question.
  function answerHandoff(action) {
    if (action === "allow") writeSetting(["handoffNote", "true"])
    if (action === "never") writeSetting(["handoffNote", "false"])
    handoffAnswerer.command = ["node", pluginDir + "/bin/handoff-answer.mjs", action === "allow" ? "allow" : "dismiss"]
    handoffAnswerer.running = true
    handoffPending = null
  }
  // The bar robot looks angry (theme red) while the default agent has a limit used up.
  readonly property bool angryRobot: userSettings.angryRobot !== undefined
    ? userSettings.angryRobot !== false : root.setting("angryRobot", true) !== false
  property bool testAngry: false   // set for 8 s by the testAngry IPC hook, to check the look in the real bar
  readonly property bool robotAngry: angryRobot && (Math.max(barSession, barWeekly) >= 1 || testAngry)
  Timer { id: testAngryTimer; interval: 8000; onTriggered: root.testAngry = false }
  readonly property bool resetAnimation: userSettings.resetAnimation !== undefined
    ? userSettings.resetAnimation !== false : root.setting("resetAnimation", true) !== false
  // Start launches the default agent with its skip-permissions flag (on by default).
  readonly property bool skipPermissions: userSettings.skipPermissions !== undefined
    ? userSettings.skipPermissions !== false : root.setting("skipPermissions", true) !== false
  // Settings (the gear), + (add an account), >_ (start the default agent), CS (Claude Squad), C (Constance)
  // and the first-run welcome each open as their own screen: the chips and usage are hidden and the header has a
  // Back button. Only one is open at a time.
  property bool welcomeOpen: false
  property bool settingsLoaded: false
  readonly property bool subView: squadOpen || addOpen || settingsOpen || agentHereOpen || constanceOpen || welcomeOpen || weeklyOpen
  function leaveSubView() { squadOpen = false; addOpen = false; settingsOpen = false; agentHereOpen = false; constanceOpen = false; welcomeOpen = false; weeklyOpen = false }
  function openSettings() { settingsOpen = true; squadOpen = false; addOpen = false; agentHereOpen = false; constanceOpen = false; welcomeOpen = false; weeklyOpen = false }
  function toggleWeekly() {
    weeklyOpen = !weeklyOpen
    if (weeklyOpen) { squadOpen = false; addOpen = false; settingsOpen = false; agentHereOpen = false; constanceOpen = false; welcomeOpen = false }
  }
  // The welcome screen opens on the first panel open after install (and again on later opens until its
  // "Got it" button writes welcomeDismissed). Auto-opened reset panels never trigger it.
  function maybeShowWelcome() {
    if (!settingsLoaded || userSettings.welcomeDismissed === true) return
    if (!opened || autoOpened || subView) return
    squadOpen = false; addOpen = false; settingsOpen = false; agentHereOpen = false; constanceOpen = false; weeklyOpen = false
    welcomeOpen = true
  }
  function dismissWelcome() { writeSetting(["welcomeDismissed", "true"]); welcomeOpen = false }
  readonly property bool showDetail: !!agent && !settingsOpen && !subView
  // An agent with two or more accounts lists each one instead of a single set of limits.
  readonly property bool hasAccounts: !!agent && Array.isArray(agent.accounts) && agent.accounts.length > 1
  // A tab shows when its agent is installed and the user hasn't hidden it, or
  // when it isn't installed and "hide uninstalled" is off. A manual hide only
  // counts while the agent is installed, so a newly installed agent appears on
  // its own unless the user hid it earlier while it was installed.
  function isShownTab(a) {
    return a.installed !== false ? hiddenAgents.indexOf(a.id) < 0 : !hideUninstalled
  }
  function writeSetting(args) {
    settingsWriter.command = ["node", root.pluginDir + "/bin/settings-set.mjs"].concat(args)
    settingsWriter.running = true
  }
  // Settings' CSV export: bin/export-csv.mjs prints the written path on stdout or one stderr line.
  property string csvExportStatus: ""
  function runCsvExport() {
    if (csvExporter.running) return
    csvExportStatus = ""
    csvExporter.command = ["node", root.pluginDir + "/bin/export-csv.mjs"]
    csvExporter.running = true
  }
  readonly property var defaultOrder: ["claude", "antigravity", "grok", "codex", "copilot", "cursor", "opencode", "kimi", "kiro", "devin", "amp"]
  // The tab order: the one you saved (drag a chip), else `tabOrder` from
  // shell.json, else the default. Agents that are in none of those (new ones) go at the end.
  // A reorder shows at once (pendingOrder) and is dropped when the saved settings.json is read back.
  property var pendingOrder: null
  readonly property var wantedOrder: {
    var v = pendingOrder !== null ? pendingOrder : (userSettings.tabOrder !== undefined ? userSettings.tabOrder : root.setting("tabOrder", ""))
    var list = Array.isArray(v) ? v : String(v).toLowerCase().split(",")
    return list.map(function(x) { return String(x).trim() }).filter(function(x) { return x !== "" })
  }
  // Every agent in order, shown or not (the gear menu lists these); `agents` is the visible subset.
  readonly property var allOrdered: {
    var byId = {}, ids = []
    rawAgents.forEach(function(a) { byId[a.id] = a; ids.push(a.id) })
    return TabOrder.ordered(ids, wantedOrder, defaultOrder).map(function(id) { return byId[id] })
  }
  readonly property var agents: allOrdered.filter(function(a) { return isShownTab(a) })
  function allIds() { return allOrdered.map(function(a) { return a.id }) }
  function saveOrder(ids) { pendingOrder = ids; writeSetting(["order", ids.join(",")]) }
  function resetOrder() { pendingOrder = defaultOrder.slice(); writeSetting(["order", "reset"]) }
  // A chip was released after being dragged (dx, dy) from where it sat: it lands on the chip nearest
  // to where it was let go (the gaps between chips count as the nearest one), and the order is saved.
  function dropChip(fromIndex, dx, dy) {
    var me = tabsRow.chipRepeater.itemAt(fromIndex)
    if (!me) return -1
    var cx = me.x + me.width / 2 + dx, cy = me.y + me.height / 2 + dy
    var to = fromIndex, best = 1e12
    for (var i = 0; i < tabsRow.chipRepeater.count; i++) {
      var c = tabsRow.chipRepeater.itemAt(i)
      if (!c) continue
      var d = Math.pow(c.x + c.width / 2 - cx, 2) + Math.pow(c.y + c.height / 2 - cy, 2)
      if (d < best) { best = d; to = i }
    }
    if (to !== fromIndex) dropTab(me.modelData.id, to)
    return to
  }
  // Dragging a chip onto another one's place: reorder the visible tabs, hidden ones keep their slots.
  function dropTab(id, toVisibleIndex) {
    var vis = agents.map(function(a) { return a.id })
    var before = agents.length > 0 ? agents[0].id : ""
    var after = TabOrder.moveTo(vis, id, toVisibleIndex)
    saveOrder(TabOrder.mergeVisible(allIds(), after))
    // A drop into the first spot makes that tab the default agent: select it
    // right away so the details and the bar switch with the order.
    var sel = TabOrder.selectAfterDrop(before, after)
    if (sel !== "") selectedId = sel
  }

  // ---- The first tab is Omarchy's default agent (so the shortcut and right-click start it).
  // bin/default-agent.mjs sets it when the first position changes; unsupported or uninstalled agents are skipped.
  readonly property string firstId: agents.length > 0 ? agents[0].id : ""
  readonly property bool firstInstalled: agents.length > 0 && !!agents[0].cli
  readonly property var defaultNames: ({ claude: "claude", antigravity: "agy", grok: "grok", codex: "codex", copilot: "copilot", cursor: "cursor-agent",
    opencode: "opencode", kimi: "kimi", kiro: "kiro-cli", devin: "devin", amp: "amp",
    qwen: "qwen", dsh: "dsh", mcode: "mcode" })
  property string currentDefault: ""
  function isDefaultAgent(a) { return !!a && currentDefault !== "" && defaultNames[a.id] === currentDefault }
  // The bar number follows only the default agent (the first tab until Omarchy's default is known):
  // its session usage, or its weekly when that is higher. -1 when it reports neither.
  readonly property var barAgent: {
    for (var i = 0; i < rawAgents.length; i++) if (isDefaultAgent(rawAgents[i])) return rawAgents[i]
    return agents.length > 0 ? agents[0] : null
  }
  readonly property string defaultAgentName: barAgent && barAgent.name ? barAgent.name : "the default agent"
  // The bar icon mirrors the agent's tab chip: chipMeters gives the same
  // session and weekly readings the chip's borders color from, and each takes
  // the chip's tint — the outside border's session color and the inside
  // fill's weekly color. The percentage and the button's active state (its
  // underline) wear the border color; the robot wears the inside color. The
  // tint rule is the chip's own (tintFor: unsure readings never go green),
  // picked for the bar's lightness. -1 means the agent reports nothing.
  readonly property var barMeters: ChipMeters.chipMeters(barAgent)
  readonly property real barSession: barMeters.session
  readonly property real barWeekly: barMeters.weekly
  readonly property bool barHasData: barSession >= 0 || barWeekly >= 0
  readonly property bool barUnsure: root.unsureReason(barAgent) !== ""
  function barTintFor(p) { return barUnsure && p < 0.6 ? root.unsureColor : root.meterColorFor(p, root.barUsage) }
  readonly property color barSessionColor: barSession >= 0 ? barTintFor(barSession) : root.barForeground
  readonly property color barRobotColor: barWeekly >= 0 ? barTintFor(barWeekly) : root.barForeground
  // The tooltip names the agent the bar represents and shows both numbers.
  readonly property string barTooltip: !barAgent ? "No agent selected"
    : "Bar shows " + defaultAgentName + (barHasData
      ? " — session " + (barSession >= 0 ? Math.round(barSession * 100) + "%" : "not reported")
        + " · weekly " + (barWeekly >= 0 ? Math.round(barWeekly * 100) + "%" : "not reported")
      : " — no limits reported")
  onFirstIdChanged: applyDefault()
  onFirstInstalledChanged: applyDefault()
  function applyDefault() {
    if (firstId === "" || defaultNames[firstId] === undefined) return
    defaultSetter.command = ["node", pluginDir + "/bin/default-agent.mjs", firstId].concat(firstInstalled ? ["installed"] : [])
    defaultSetter.running = true
  }
  Process { id: defaultSetter; running: false }
  FileView {
    path: root.home + "/.config/omarchy/defaults/agent"
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: root.currentDefault = String(text() || "").trim()
    onLoadFailed: root.currentDefault = ""
  }
  // Resets/celebration, selection and models-row logic, moved verbatim into
  // PanelResetsLogic.qml (split out of this file). `root` is this panel; every
  // name the block owned is re-declared here so the rest of the panel keeps
  // working unchanged.
  PanelResetsLogic {
    id: resetsLogic
    root: root
  }

  // --- the block's state, re-exposed so root.X keeps working ---------------
  property alias selectedId: resetsLogic.selectedId
  property alias daysOpen: resetsLogic.daysOpen
  property alias nowMs: resetsLogic.nowMs
  readonly property int flashMs: resetsLogic.flashMs
  property alias flashNow: resetsLogic.flashNow
  property alias testResets: resetsLogic.testResets
  property alias testKinds: resetsLogic.testKinds
  readonly property var testButtons: resetsLogic.testButtons
  readonly property bool anyFlashing: resetsLogic.anyFlashing
  readonly property int selectedIndex: resetsLogic.selectedIndex
  readonly property var agent: resetsLogic.agent
  readonly property bool showUnusedModels: resetsLogic.showUnusedModels
  property alias modelsExpanded: resetsLogic.modelsExpanded
  readonly property int modelsCollapsedCount: resetsLogic.modelsCollapsedCount

  // --- the block's functions ------------------------------------------------
  function resetTimeOf(a) { return resetsLogic.resetTimeOf(a) }
  function isFlashing(a) { return resetsLogic.isFlashing(a) }
  function resetKindOf(a) { return resetsLogic.resetKindOf(a) }
  function magnitudeForWindow(win) { return resetsLogic.magnitudeForWindow(win) }
  function magnitudeOf(a) { return resetsLogic.magnitudeOf(a) }
  function checkAntigravitySurprise() { resetsLogic.checkAntigravitySurprise() }
  function playAntigravitySurprise(at, fromClick) { resetsLogic.playAntigravitySurprise(at, fromClick) }
  function pressTest(t) { resetsLogic.pressTest(t) }
  function fireTest(id, kind, win) { resetsLogic.fireTest(id, kind, win) }
  function allModelRows(a) { return resetsLogic.allModelRows(a) }
  function modelRowsFor(a) { return resetsLogic.modelRowsFor(a) }
  function removingText(r) { return resetsLogic.removingText(r) }
  function grayReason(a) { return resetsLogic.grayReason(a) }
  function grayFix(a) { return resetsLogic.grayFix(a) }
  function runFix(f) { resetsLogic.runFix(f) }
  function fullestMeter(a) { return resetsLogic.fullestMeter(a) }
  function clamp(v, lo, hi) { return resetsLogic.clamp(v, lo, hi) }
  function selectIndex(i) { resetsLogic.selectIndex(i) }

  // Header buttons, as in the stock panel's hero corner.
  // +  Omarchy's add-subscription flow in a terminal (for the selected tab's provider when it has one).
  // >_ the default agent, exactly as the stock button starts it (`omarchy-agent --pick`).
  // The + button opens a short picker of the agents Omarchy can add an account for; picking one runs Omarchy's own
  // add-account flow for it in a terminal. (It used to jump straight to the selected tab's provider.)
  property bool addOpen: false
  readonly property var addProviders: [{ id: "claude", name: "Claude Code" }, { id: "codex", name: "Codex" }, { id: "grok", name: "Grok" }]
  function toggleAdd() { addOpen = !addOpen; if (addOpen) { squadOpen = false; settingsOpen = false; agentHereOpen = false; constanceOpen = false; welcomeOpen = false; weeklyOpen = false } }
  function addSubscription(provider) {
    if (!root.bar || !provider) return
    root.bar.run("omarchy-launch-floating-terminal-with-presentation bash " + pluginDir + "/bin/add-account.sh " + provider)
    close()
  }
  // The header >_ button opens its own screen: the same folder picker as CS, then Start runs the default agent in a tiled
  // terminal there (bin/agent-here.sh, in the stock agent window class org.omarchy.agent). The bar's right-click and the
  // keyboard shortcut are Omarchy's own and still start it at once, with no picker.
  // The header >_ button's folder/name picker logic lives in PanelPickersLogic.qml
  // (split out of this file): the agentHere and squad picker state and functions,
  // the folder-usage FileView, and the Processes behind agentLauncher, repoLister,
  // the folder-* readers/writers, zenityCheck and the two zenity dialogs
  // (Process { id: folderBrowser } and Process { id: nameAsker } — re-exposed
  // through the aliases below). `root` is this panel; every name the block owned
  // is re-declared here so the rest of the panel keeps working unchanged.
  PanelPickersLogic {
    id: pickersLogic
    root: root
  }

  // repoLister and zenityCheck are aliased by PanelPickersLogic.qml; the
  // toggle functions below start them if they haven't run yet.

  // --- the block's state, re-exposed so root.X keeps working ---------------
  property alias agentHereOpen: pickersLogic.agentHereOpen
  property alias folderUsageRecords: pickersLogic.folderUsageRecords
  property alias folderUsageRefreshedAt: pickersLogic.folderUsageRefreshedAt
  property alias folderPins: pickersLogic.folderPins
  property alias folderRestored: pickersLogic.folderRestored
  property alias hiddenFolderTimes: pickersLogic.hiddenFolderTimes
  property alias folderPreferencesReady: pickersLogic.folderPreferencesReady
  readonly property bool folderPreferenceBusy: pickersLogic.folderPreferenceBusy
  property alias showHiddenFolders: pickersLogic.showHiddenFolders
  property alias folderPickerEntries: pickersLogic.folderPickerEntries
  property alias folderPickerByFolder: pickersLogic.folderPickerByFolder
  property alias folderPickerGroups: pickersLogic.folderPickerGroups
  property alias folderPickerReady: pickersLogic.folderPickerReady
  property alias folderPickerScanQueued: pickersLogic.folderPickerScanQueued
  property alias folderPickerScanKey: pickersLogic.folderPickerScanKey
  readonly property bool agentHereReady: pickersLogic.agentHereReady
  property alias agentHereError: pickersLogic.agentHereError
  property alias folderActionError: pickersLogic.folderActionError
  property alias agentHereStarting: pickersLogic.agentHereStarting
  property alias squadOpen: pickersLogic.squadOpen
  property alias squadHasCs: pickersLogic.squadHasCs
  property alias squadRepos: pickersLogic.squadRepos
  property alias squadRepo: pickersLogic.squadRepo
  property alias squadNewName: pickersLogic.squadNewName
  property alias squadZenity: pickersLogic.squadZenity
  property alias folderBrowser: pickersLogic.folderBrowser
  property alias nameAsker: pickersLogic.nameAsker

  // --- the block's functions ------------------------------------------------
  function folderActivityByPath() { return pickersLogic.folderActivityByPath() }
  function folderPickerEntry(folder) { return pickersLogic.folderPickerEntry(folder) }
  function folderIsPinned(folder) { return pickersLogic.folderIsPinned(folder) }
  function folderManualHidden(entry) { return pickersLogic.folderManualHidden(entry) }
  function folderDefaultHidden(entry) { return pickersLogic.folderDefaultHidden(entry) }
  function folderEntryVisible(entry) { return pickersLogic.folderEntryVisible(entry) }
  function folderCandidates() { return pickersLogic.folderCandidates() }
  function refreshFolderPickerScan(force) { pickersLogic.refreshFolderPickerScan(force) }
  function ensureVisibleStartFolder() { pickersLogic.ensureVisibleStartFolder() }
  function startFolderRepos() { return pickersLogic.startFolderRepos() }
  function hiddenFolderRepos() { return pickersLogic.hiddenFolderRepos() }
  function runFolderPreferenceAction(args) { pickersLogic.runFolderPreferenceAction(args) }
  function toggleFolderPin(folder) { pickersLogic.toggleFolderPin(folder) }
  function hideFolder(folder) { pickersLogic.hideFolder(folder) }
  function restoreFolder(folder) { pickersLogic.restoreFolder(folder) }
  function folderUsageEntries(folder) { return pickersLogic.folderUsageEntries(folder) }
  function refreshFolderUsage() { pickersLogic.refreshFolderUsage() }
  function toggleAgentHere() { pickersLogic.toggleAgentHere() }
  function agentHereCommand() { return pickersLogic.agentHereCommand() }
  function launchAgentHere() { pickersLogic.launchAgentHere() }
  // Same rule as Start: the panel closes only after the Claude Squad window really opened, else it shows why.
  property string squadError: ""
  property bool squadStarting: false
  Process {
    id: squadLauncher
    running: false
    stderr: StdioCollector { id: squadLauncherErr }
    onExited: function(code) {
      root.squadStarting = false
      if (code === 0) root.close()
      else root.squadError = String(squadLauncherErr.text).trim() || ("The terminal didn't open (exit " + code + ").")
    }
  }
  function shortPath(p) {
    var s = String(p)
    if (s.indexOf(root.home + "/Projects/") === 0) return s.slice((root.home + "/Projects/").length)
    return s.indexOf(root.home) === 0 ? "~" + s.slice(root.home.length) : s
  }
  function folderName(p) {
    var s = String(p).replace(/\/+$/, "")
    return s === "" || s === "/" ? s : s.slice(s.lastIndexOf("/") + 1)
  }
  Process {
    id: squadCheck
    command: ["bash", "-c", "PATH=$HOME/.local/bin:$PATH command -v cs >/dev/null"]
    onExited: function(code) { root.squadHasCs = code === 0 ? "yes" : "no" }
  }
  function toggleSquad() {
    squadOpen = !squadOpen
    if (squadOpen) { addOpen = false; settingsOpen = false; agentHereOpen = false; constanceOpen = false; welcomeOpen = false; weeklyOpen = false }
    if (squadOpen) {
      squadRepo = ""; squadNewName = ""
      if (!pickersLogic.repoLister.running) pickersLogic.repoLister.running = true
      if (!pickersLogic.zenityCheck.running) pickersLogic.zenityCheck.running = true
      var first = {}
      if (agent && agent.cli) first[agent.id] = true
      squadPicked = first
      if (!squadCheck.running) squadCheck.running = true
    }
  }
  function installSquad() {
    if (root.bar) root.bar.run("omarchy-launch-tui --app-id=org.omarchy.squad bash " + pluginDir + "/bin/squad.sh --install")
    close()
  }
  // The agents ticked in the picker (agent id -> true). Opening the picker ticks the selected tab's agent.
  property var squadPicked: ({})
  readonly property var squadClis: {
    var out = []
    allOrdered.forEach(function(a) { if (squadPicked[a.id] && a.cli) out.push(a.cli) })
    return out
  }
  function toggleSquadAgent(id) {
    var next = Object.assign({}, squadPicked); next[id] = !next[id]
    squadPicked = next
  }
  // Runs `cs -p <agent>` for each ticked agent. squad.sh settles the git repo folder once (pick or create one
  // if there is none), runs the first agent in that terminal and opens a terminal for each of the others.
  readonly property bool squadReady: squadClis.length > 0 && (squadRepo !== "" || squadNewName !== "")
  // The command that opens the ONE Squad window: the folder is handed over through the environment, so squad.sh doesn't ask.
  function squadCommand() {
    var env = squadNewName !== "" ? "SQUAD_NEW=" + squadNewName : "SQUAD_DIR=" + squadRepo
    return ["omarchy-launch-tui", "--app-id=org.omarchy.squad", "env", env, "bash", pluginDir + "/bin/squad.sh"].concat(squadClis)
  }
  function launchSquad() {
    if (!squadReady || squadLauncher.running) return
    squadError = ""
    squadStarting = true
    squadLauncher.command = ["bash", pluginDir + "/bin/launch-wait.sh", "org.omarchy.squad", "20"].concat(squadCommand())
    squadLauncher.running = true
  }

  // Constance (the C button): the owner gives her a goal; bin/constance.mjs runs her in the background as Claude Code
  // (Opus) on his paid plan, hands routine pieces to free agents under their limits, reviews what comes back and
  // reports. This screen shows the goal box, every agent and what it is working on, her pace, Stop, and the log.
  // She keeps working with the panel closed; the job file lets her pick up after a shell restart (recover, at load).
  // Constance's state and runners live in PanelConstanceState.qml and PanelConstanceRunners.qml;
  // the aliases and one-line forwarders below keep every root.X / bare X working.
  PanelConstanceState { id: constanceState; root: root; constancePanel: constancePanel }
  PanelConstanceRunners { id: constanceRunners; root: root; constancePanel: constancePanel }
  property alias constanceOpen: constanceState.constanceOpen
  property alias constanceTyping: constanceState.constanceTyping
  property alias constanceLogPointing: constanceState.constanceLogPointing
  function copyText(t) { return constanceState.copyText(t) }
  function copyConstanceLog() { return constanceState.copyConstanceLog() }
  function copyConstanceSummary() { return constanceState.copyConstanceSummary() }
  property alias constance: constanceState.constance
  property alias constanceError: constanceState.constanceError
  property alias constanceReadError: constanceRunners.constanceReadError
  property alias constanceInstance: constanceState.constanceInstance
  property alias constanceInstanceIds: constanceState.constanceInstanceIds
  function constanceInstanceId() { return constanceState.constanceInstanceId() }
  function constanceInstanceEnv() { return constanceState.constanceInstanceEnv() }
  function constanceInstanceArgv() { return constanceState.constanceInstanceArgv() }
  function constanceOverviewRows() { return constanceState.constanceOverviewRows() }
  function constanceSwitchIds() { return constanceState.constanceSwitchIds() }
  function constanceSwitchIndex() { return constanceState.constanceSwitchIndex() }
  function constanceSwitchFolder() { return constanceState.constanceSwitchFolder() }
  function constanceSwitchMoved(i) { return constanceState.constanceSwitchMoved(i) }
  function constanceNextAddId() { return constanceState.constanceNextAddId() }
  function constanceAddInstance() { return constanceState.constanceAddInstance() }
  property alias constancePractice: constanceState.constancePractice
  property alias constanceModel: constanceState.constanceModel
  property alias constanceActive: constanceState.constanceActive
  property alias constanceFinished: constanceState.constanceFinished
  property alias constanceLastOpen: constanceState.constanceLastOpen
  property alias constanceLastReport: constanceState.constanceLastReport
  property alias constanceLastReportId: constanceState.constanceLastReportId
  function toggleLastGoal() { return constanceState.toggleLastGoal() }
  function refreshConstance() { return constanceState.refreshConstance() }
  function startConstance(goal) { return constanceState.startConstance(goal) }
  function stopConstance() { return constanceState.stopConstance() }
  property alias constanceStateBase: constanceState.constanceStateBase
  property alias constanceDir: constanceState.constanceDir
  function keepConstanceGoing() { return constanceState.keepConstanceGoing() }
  function constanceAgentName(id) { return constanceState.constanceAgentName(id) }
  function constanceJobOf(id) { return constanceState.constanceJobOf(id) }
  function constanceCopyRows(a) { return constanceState.constanceCopyRows(a) }
  function constanceCopiesLine(c) { return constanceState.constanceCopiesLine(c) }
  function constanceGoalLine() { return constanceState.constanceGoalLine() }
  function constanceLogLine(e) { return constanceState.constanceLogLine(e) }
  function constanceClaudeLine() { return constanceState.constanceClaudeLine() }
  property alias constanceGroups: constanceState.constanceGroups
  property alias constanceCantOpen: constanceState.constanceCantOpen
  property alias constanceBoard: constanceState.constanceBoard
  property alias constanceStage: constanceState.constanceStage
  property alias constanceRev: constanceState.constanceRev
  property alias constanceRevNeedle: constanceState.constanceRevNeedle
  property alias constanceRevShare: constanceState.constanceRevShare
  property alias constanceRevCaption: constanceState.constanceRevCaption
  property alias constanceGoalQueue: constanceState.constanceGoalQueue
  property alias constanceScorecard: constanceState.constanceScorecard
  property alias constanceSpareOn: constanceState.constanceSpareOn
  property alias constanceChecklistDone: constanceState.constanceChecklistDone
  property alias constanceChecklistTotal: constanceState.constanceChecklistTotal
  property alias constanceRunningCount: constanceState.constanceRunningCount
  property alias constanceSessionUsed: constanceState.constanceSessionUsed
  property alias constanceLeverage: constanceState.constanceLeverage
  property alias constancePerPctText: constanceState.constancePerPctText
  property alias constancePerPctColor: constanceState.constancePerPctColor
  property alias constanceLeverageTileText: constanceState.constanceLeverageTileText
  property alias constanceLeverageTileColor: constanceState.constanceLeverageTileColor
  property alias constanceMilk: constanceState.constanceMilk
  property alias constanceMilkBand: constanceState.constanceMilkBand
  property alias constanceMilkSteps: constanceState.constanceMilkSteps
  function constanceMilkStepAt(v) { return constanceState.constanceMilkStepAt(v) }
  property alias constanceMilkStep: constanceState.constanceMilkStep
  property alias constanceMilkStepText: constanceState.constanceMilkStepText
  property alias constanceBrain: constanceState.constanceBrain
  property alias constanceBrainInfo: constanceState.constanceBrainInfo
  property alias constanceBrainCaption: constanceState.constanceBrainCaption
  property alias constanceMilkLabel: constanceState.constanceMilkLabel
  property alias constanceLeadCaption: constanceState.constanceLeadCaption
  property alias constanceWeek: constanceState.constanceWeek
  property alias constanceWeekText: constanceState.constanceWeekText
  property alias constanceNow: constanceState.constanceNow
  property alias constanceJobReader: constanceRunners.constanceJobReader
  property alias constanceTakeoverRunner: constanceRunners.constanceTakeoverRunner
  property alias constanceGoalsRunner: constanceRunners.constanceGoalsRunner
  property alias constanceReader: constanceRunners.constanceReader
  property alias constanceStarter: constanceRunners.constanceStarter
  property alias constanceStopper: constanceRunners.constanceStopper
  property alias autoCloseTimer: autoCloseTimer   // PanelResetsLogic restarts it through root
  property alias constanceAdder: constanceRunners.constanceAdder
  property alias constanceRecover: constanceRunners.constanceRecover
  function constanceTook(ms) { return constanceRunners.constanceTook(ms) }
  function constanceCardTime(c) { return constanceRunners.constanceCardTime(c) }
  function constanceStatusColor(st) { return constanceRunners.constanceStatusColor(st) }
  property alias constanceCardOpen: constanceRunners.constanceCardOpen
  property alias constanceJobDetail: constanceRunners.constanceJobDetail
  function openConstanceCard(id) { return constanceRunners.openConstanceCard(id) }
  function constanceJobReport(d) { return constanceRunners.constanceJobReport(d) }
  property alias constanceAddingGoal: constanceRunners.constanceAddingGoal
  property alias constanceEditId: constanceRunners.constanceEditId
  function constanceGoals(args) { return constanceRunners.constanceGoals(args) }
  function constanceTakeOver(id) { return constanceRunners.constanceTakeOver(id) }
  property alias constanceQueueHeld: constanceRunners.constanceQueueHeld
  function constanceWhere() { return constanceRunners.constanceWhere() }
  function submitConstanceGoal() { return constanceRunners.submitConstanceGoal() }
  function editQueuedGoal(g) { return constanceRunners.editQueuedGoal(g) }
  function cancelGoalEdit() { return constanceRunners.cancelGoalEdit() }
  property alias constanceLogOpen: constanceRunners.constanceLogOpen
  property alias constanceJobsCollapsed: constanceRunners.constanceJobsCollapsed
  property alias constanceLogJob: constanceRunners.constanceLogJob
  property alias constanceLogWorker: constanceRunners.constanceLogWorker
  property alias constanceLogKind: constanceRunners.constanceLogKind
  property alias constanceLogGroup: constanceRunners.constanceLogGroup
  property alias constanceLogCollapsed: constanceRunners.constanceLogCollapsed
  property alias constanceHistoryAll: constanceRunners.constanceHistoryAll
  function constanceLogWho(e) { return constanceRunners.constanceLogWho(e) }
  property alias constanceLogFilters: constanceRunners.constanceLogFilters
  property alias constanceLogShown: constanceRunners.constanceLogShown
  function constanceLogGroupOf(e) { return constanceRunners.constanceLogGroupOf(e) }
  property alias constanceLogGroups: constanceRunners.constanceLogGroups
  function toggleConstanceLogGroup(key) { return constanceRunners.toggleConstanceLogGroup(key) }
  function constanceLogEntryText(e) { return constanceRunners.constanceLogEntryText(e) }
  function copyConstanceLogGroup(g) { return constanceRunners.copyConstanceLogGroup(g) }
  function constanceHistoryLine(h) { return constanceRunners.constanceHistoryLine(h) }
  function refreshNow() { return constanceRunners.refreshNow() }
  function expireResets() { return constanceRunners.expireResets() }
  function fmtTokens(n) { return constanceRunners.fmtTokens(n) }
  function countdown(resetsAt) { return constanceRunners.countdown(resetsAt) }
  function resetClock(resetsAt) { return constanceRunners.resetClock(resetsAt) }
  function dayLabel(date, isToday) { return constanceRunners.dayLabel(date, isToday) }
  function toggleConstance() {
    constanceOpen = !constanceOpen
    if (constanceOpen) {
      squadOpen = false; addOpen = false; settingsOpen = false; agentHereOpen = false; welcomeOpen = false; weeklyOpen = false
      constanceError = ""
      constanceLastOpen = false
      if (!pickersLogic.repoLister.running) pickersLogic.repoLister.running = true
      if (!pickersLogic.zenityCheck.running) pickersLogic.zenityCheck.running = true
      refreshConstance()
    }
  }

  // Hidden on a machine with nothing to show; stays when tabs were hidden by the
  // user so the gear is still reachable to bring them back.
  visible: agents.length > 0 || hiddenAgents.length > 0 || settingsOpen
  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  Timer {
    id: autoCloseTimer
    interval: 5000
    repeat: false
    onTriggered: if (root.autoOpened && root.opened) root.close()
  }

  onOpenedChanged: if (!opened) { autoOpened = false; autoCloseTimer.stop(); squadOpen = false; addOpen = false; agentHereOpen = false; constanceOpen = false; welcomeOpen = false; weeklyOpen = false; settingsLoaded = false; constancePanel.goalArea.focus = false; constanceTyping = false } else {
    daysOpen = false
    modelsExpanded = false
    settingsOpen = false
    weeklyOpen = false
    nowMs = Date.now()
    refreshNow()
    Qt.callLater(function() { if (!root.autoOpened) keyCatcher.forceActiveFocus() })
    Qt.callLater(root.maybeShowWelcome)
  }

  // ------------------------------------------------------------------ data
  // The data IO (the data.json/antigravity-surprise/settings.json FileViews,
  // the Processes behind settingsWriter, csvExporter, surpriseStateWriter,
  // testNotifier and the collector, playTest, and the refresh/flash/reset
  // Timers) lives in PanelDataIO.qml (split out of this file). `root` is this
  // panel; the ids it re-exposes are aliased below so the rest of the panel
  // keeps working unchanged.
  PanelDataIO {
    id: dataIO
    root: root
  }

  // --- the block's ids, re-exposed so root.X keeps working -----------------
  property alias settingsWriter: dataIO.settingsWriter
  readonly property string settingsWriteError: dataIO.settingsWriteError
  property alias csvExporter: dataIO.csvExporter
  property alias surpriseStateWriter: dataIO.surpriseStateWriter
  property alias testNotifier: dataIO.testNotifier
  property alias collector: dataIO.collector

  // --- the block's functions ------------------------------------------------
  function playTest(clip) { dataIO.playTest(clip) }

  IpcHandler {
    target: root.ipcTarget
    function open(): void { root.open() }
    function close(): void { root.close() }
    function toggle(): void { root.toggle() }
    function refresh(): string { root.refreshNow(); return "ok" }
    function testAutoOpen(): string { root.autoCelebrate("claude"); root.fireTest("claude"); return "ok" }
    function testSurprise(): string { root.fireTest("antigravity", "surprise"); return "ok" }
    function testSurpriseAutoOpen(): string { root.autoCelebrate("antigravity"); root.fireTest("antigravity", "surprise"); return "ok" }
    // Test hook: press Settings' Test reset button `i` (0 session, 1 weekly, 2 surprise), same path as a click.
    function pressTest(i: string): string { var t = root.testButtons[Number(i)]; if (!t) return "no such button"; root.pressTest(t); return t.win }
    // Test hook: show the angry robot for 8 seconds (only if the gear switch is on).
    function testAngry(): string { root.testAngry = true; testAngryTimer.restart(); return root.robotAngry ? "angry" : "switched off" }

    function testCelebration(): string { root.fireTest("claude"); return "ok" }
    function testWindow(window: string): string { root.fireTest("claude", "scheduled", window); return "ok" }
    function testWindowAutoOpen(window: string): string { root.autoCelebrate("claude"); root.fireTest("claude", "scheduled", window); return "ok" }
    // Test hook: show exactly one screen: "main", "settings", "add", "squad" or "agent" (used to retake the README screenshots).
    function view(name: string): string { root.leaveSubView(); if (name === "settings") root.openSettings(); else if (name === "add") root.toggleAdd(); else if (name === "squad") root.toggleSquad(); else if (name === "agent") root.toggleAgentHere(); else if (name === "constance") root.toggleConstance(); else if (name === "week") root.toggleWeekly(); else if (name === "welcome") root.welcomeOpen = true; return name }
    function settings(): string { if (root.settingsOpen) root.settingsOpen = false; else root.openSettings(); return root.settingsOpen ? "open" : "closed" }
    // Test hook: show the picker as if cs were missing (or present) without running the check.
    function squadPreview(state: string): string { root.squadOpen = true; root.squadHasCs = state; return state }
    // Test hook: select a tab by agent id (used to retake the README screenshots).
    function select(id: string): string { root.selectedId = id; return root.selectedId }
    function add(): string { root.toggleAdd(); return root.addOpen ? "open" : "closed" }
    // Test hooks for the Claude Squad view: set the folder step and read back the command Run would execute.
    function squadSetRepo(p: string): string { root.squadRepo = p; root.squadNewName = ""; return root.squadRepo }
    function squadSetNew(n: string): string { root.squadNewName = n; root.squadRepo = ""; return root.squadNewName }
    function squadCmd(): string { return root.squadReady ? JSON.stringify(root.squadCommand()) : "not ready" }
    function squadState(): string { return JSON.stringify({ open: root.squadOpen, repos: root.squadRepos, repo: root.squadRepo, create: root.squadNewName, cs: root.squadHasCs, zenity: root.squadZenity }) }
    // Test hook for the agent screen (the header terminal button): the command Start would run.
    // Test hook: pick a folder and press Start, through the same function the button calls.
    function agentStart(p: string): string { root.agentHereOpen = true; root.squadRepo = p; root.squadNewName = ""; root.launchAgentHere(); return "started" }
    function agentCmd(): string { return root.agentHereReady ? JSON.stringify(root.agentHereCommand()) : "not ready" }
    function folderPickerState(): string { return JSON.stringify({ ready: root.folderPickerReady, visible: root.startFolderRepos(), hidden: root.hiddenFolderRepos(), entries: root.folderPickerEntries }) }
    function squad(): string { root.toggleSquad(); return root.squadOpen ? "open" : "closed" }
    function constance(): string { root.toggleConstance(); return root.constanceOpen ? "open" : "closed" }
    // Test hook: save an image of the panel's contents alone (no other window can appear in it).
    function shot(file: string): string { column.grabToImage(function(r) { r.saveToFile(file) }); return file }
    function resetOrder(): string { root.resetOrder(); return "ok" }
    // Test hook: drop chip `from` as if it were dragged onto chip `to` (same hit-testing as a real drag).
    function dropOnto(from: string, to: string): string {
      var a = tabsRow.chipRepeater.itemAt(Number(from)), b = tabsRow.chipRepeater.itemAt(Number(to))
      if (!a || !b) return "no such chip"
      return "dropped on " + root.dropChip(Number(from), b.x + b.width / 2 - a.x - a.width / 2, b.y + b.height / 2 - a.y - a.height / 2)
    }
    function next(): string { root.selectIndex(root.selectedIndex + 1); return "ok" }
  }

  BarIconButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    // Two readings, two colors, mirroring the agent's tab chip: the built-in
    // label draws the percentage and the button's active state draws its
    // underline — both in the session (chip border) color — while the robot
    // glyph takes the weekly (chip inside) color. labelText gives the label
    // the same metrics, spacing and vertical centering it always had.
    iconComponent: Component {
      OpticalGlyph {
        implicitWidth: Style.bar.iconCanvas
        implicitHeight: Style.bar.iconCanvas
        text: root.robotAngry ? "\u{f169d}" : "\u{f16a3}"
        fontFamily: root.fontFamily
        fontSize: Style.bar.iconFont
        paintedSize: Style.bar.iconSize
        color: root.barRobotColor
      }
    }
    labelText: root.barSession >= 0 ? Math.round(root.barSession * 100) + "%" : ""
    slotSize: Style.bar.iconSlot * (root.barHasData ? 2 : 1)
    active: root.barHasData
    activeColor: root.barSessionColor
    tooltipText: root.barTooltip
    onPressed: function(buttonCode) {
      if (buttonCode === Qt.MiddleButton) root.selectIndex(root.selectedIndex + 1)
      else root.toggle()
    }
  }

  KeyboardPanel {
    id: panel
    anchorItem: button
    owner: root
    bar: root.bar
    open: root.opened
    yielding: folderBrowser.running || nameAsker.running
    focusTarget: root.autoOpened ? null : keyCatcher
    // An automatic (reset) open must never take the keyboard: override the
    // panel's exclusive focus prime with none. A manual open is unchanged.
    WlrLayershell.keyboardFocus: root.autoOpened ? WlrKeyboardFocus.None
      : (panel.open ? (panel.focusPrimed ? WlrKeyboardFocus.OnDemand : WlrKeyboardFocus.Exclusive) : WlrKeyboardFocus.None)
    contentWidth: panel.fittedContentWidth(Style.space(520))
    contentHeight: panel.fittedContentHeight(column.implicitHeight, Style.space(660))

    PanelKeyCatcher {
      id: keyCatcher
      anchors.fill: parent
      blocked: root.constanceTyping   // the goal box owns the keys while it has focus

      // Pointing at the auto-opened panel means the user wants it: keep it open.
      HoverHandler {
        onHoveredChanged: if (hovered && root.autoOpened) autoCloseTimer.stop()
      }
      onMoveRequested: function(dx, dy) {
        // Left/Right cycle Constance's instances while her view is open — but never while the
        // goal TextArea has the keys (keyCatcher is blocked then, and this stays quiet regardless).
        if (dx !== 0) {
          if (root.constanceOpen && !constancePanel.goalArea.activeFocus) {
            if (dx > 0) constancePanel.constanceInstanceSwitcher.next(); else constancePanel.constanceInstanceSwitcher.prev()
          } else root.selectIndex(root.selectedIndex + dx)
        }
        if (dy !== 0) flick.contentY = root.clamp(flick.contentY + dy * Style.space(56), 0, Math.max(0, flick.contentHeight - flick.height))
      }
      onActivateRequested: root.daysOpen = !root.daysOpen
      onCloseRequested: root.close()
      onTabRequested: function(direction) { root.switchPanel(direction) }
      onTextKey: function(t) { if (t === "r" || t === "R") root.refreshNow() }

      Flickable {
        id: flick
        anchors.top: parent.top
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        contentWidth: width
        contentHeight: column.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.VerticalFlick
        interactive: contentHeight > height
        acceptedButtons: root.constanceLogPointing ? Qt.NoButton : Qt.LeftButton
        ScrollBar.vertical: ScrollBar { policy: ScrollBar.AlwaysOn; interactive: true }

        Column {
          id: column
          width: flick.width
          spacing: Style.space(12)

          // ---------------- Panel header, handoff card, add picker, agent-here and Claude Squad
          // views (PanelSubViews.qml, split out of this file).
          PanelSubViews {
            root: root
            folderBrowser: pickersLogic.folderBrowser
            nameAsker: pickersLogic.nameAsker
          }

          // ---------------- Constance view (the C header button): the goal box and folder while she is free; the goal,
          // her pace and Stop while she works; every agent and what it is on; and the log of every handoff and result.
          Column {
            id: constanceView
            visible: root.constanceOpen
            width: parent.width
            spacing: Style.space(14)

            // First half: the tiles, instance switcher, Brain/Milk, goal box, goal
            // line, report, Now/progress, leverage and Rev tiles (PanelConstance.qml).
            PanelConstance {
              id: constancePanel
              root: root
              keyCatcher: keyCatcher
              constanceStarter: constanceRunners.constanceStarter
              constanceGoalsRunner: constanceRunners.constanceGoalsRunner
              constanceStopper: constanceRunners.constanceStopper
              folderBrowser: pickersLogic.folderBrowser
              nameAsker: pickersLogic.nameAsker
            }

            // Second half: checklist, queue, job cards, scorecard, history, log and
            // agents (PanelConstanceBoard.qml).
            PanelConstanceBoard {
              root: root
              keyCatcher: keyCatcher
              goalArea: constancePanel.goalArea
            }
          }

          // ---------------- Week view (the Week header button): the collector's weekly summary from
          // data.json — this week's tokens per agent, busiest day and resets hit.
          Column {
            id: weeklyView
            visible: root.weeklyOpen
            width: parent.width
            spacing: Style.space(8)
            WeeklySummary {
              width: parent.width
              summary: root.weekly && Array.isArray(root.weekly.agents) ? root.weekly : ({ agents: [] })
              textColor: root.foreground
              mutedColor: root.dim
              barColor: Color.accent
              fontFamily: root.fontFamily
            }
          }

          // ---------------- Tabs: full names, wrap rather than truncate (PanelTabs.qml)
          PanelTabs {
            id: tabsRow
            root: root
          }

          Text {
            visible: root.agents.length === 0 && !root.settingsOpen && !root.subView
            width: parent.width
            topPadding: Style.space(24)
            text: "No supported agent CLIs found."
            color: root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.body
            horizontalAlignment: Text.AlignHCenter
          }

          // ---------------- Header: name + plan, with the settings gear at the right
          Item {
            id: headerRow
            visible: !root.subView
            width: parent.width
            height: headerName.implicitHeight

            Row {
              visible: root.showDetail
              spacing: Style.space(10)
              anchors.verticalCenter: parent.verticalCenter
              Text {
                id: headerName
                textFormat: Text.PlainText
                text: root.agent ? root.agent.name : ""
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: Style.font.title
                font.bold: true
              }
              Text {
                textFormat: Text.PlainText
                anchors.baseline: parent.children[0].baseline
                text: root.agent && root.agent.plan ? root.agent.plan : ""
                color: root.dim
                font.family: root.fontFamily
                font.pixelSize: Style.font.body
              }
            }
            Text {
              visible: root.settingsOpen
              anchors.verticalCenter: parent.verticalCenter
              textFormat: Text.PlainText
              text: "Settings"
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.title
              font.bold: true
            }
          }

          // ---------------- Welcome view: the first-run screen, three tips and a dismiss button.
          // Shows on the first panel open after install until "Got it" writes welcomeDismissed.
          WelcomeView {
            open: root.welcomeOpen
            foreground: root.foreground
            dim: root.dim
            fontFamily: root.fontFamily
            onDismissed: root.dismissWelcome()
          }

          // ---------------- Settings view: replaces the agent details while open
          PanelSettings {
            id: settingsView
            root: root
            csvExporter: dataIO.csvExporter
          }

          // ---------------- Agent detail: data notices, fix tile, LIMITS / ACCOUNTS / Resets /
          // MODELS / tokens-by-day / 30-day history (PanelAgentDetail.qml, split out of this file).
          PanelAgentDetail {
            root: root
            column: column
          }
        }
      }

      // Jump to either end of the scroll view; the always-on bar covers dragging too.
      Row {
        anchors.right: parent.right
        anchors.rightMargin: Style.space(14)
        anchors.bottom: parent.bottom
        anchors.bottomMargin: Style.space(6)
        spacing: Style.space(4)
        MiniChip { root: root; label: "Top"; tip: "Scroll to the top"; onClicked: flick.contentY = 0 }
        MiniChip { root: root; label: "Bottom"; tip: "Scroll to the bottom"; onClicked: flick.contentY = Math.max(0, flick.contentHeight - flick.height) }
      }
    }
  }
}
