import QtQuick
import Quickshell
import Quickshell.Io

// Folder/name picker logic, extracted verbatim from Panel.qml lines 520-871:
// the agentHereOpen flag, all folder-picker state (folderUsage*, folderPins,
// folderRestored, hiddenFolderTimes, folderPreferencesReady, showHiddenFolders,
// folderPicker*), the folder picker functions (folderActivityByPath,
// folderPickerEntry, folderIsPinned, folder*Hidden, folderEntryVisible,
// folderCandidates, refreshFolderPickerScan, ensureVisibleStartFolder,
// startFolderRepos, hiddenFolderRepos, runFolderPreferenceAction,
// toggleFolderPin, hideFolder, restoreFolder, folderUsageEntries,
// refreshFolderUsage, toggleAgentHere, agentHereCommand, launchAgentHere),
// the shared folder picker state (squadRepos, squadRepo,
// squadNewName, squadZenity), the agentHere launch state
// (agentHereReady/agentHereError/agentHereStarting), and the Process objects
// behind folderBrowser, nameAsker and FolderPicker: agentLauncher, repoLister,
// folderUsageRefresh, folderPreferencesRead, folderPreferenceAction,
// folderPickerScan, the folder-usage FileView, zenityCheck, folderBrowser,
// nameAsker. `root` is the Panel; every Panel member this block does not own
// is reached as root.*. folderBrowser and nameAsker are aliased so the panel
// can pass them to FolderPicker (panel/widgets) and read .running for its
// keyboard-panel yield.
Item {
  id: pickersLogic

  required property var root

  property alias folderBrowser: folderBrowser
  property alias nameAsker: nameAsker
  property alias repoLister: repoLister
  property alias zenityCheck: zenityCheck

  property bool agentHereOpen: false
  property var folderUsageRecords: []
  property double folderUsageRefreshedAt: 0
  property var folderPins: []
  property var folderRestored: []
  property var hiddenFolderTimes: ({})
  property bool folderPreferencesReady: false
  property string folderActionError: ""
  readonly property bool folderPreferenceBusy: folderPreferenceAction.running
  property bool showHiddenFolders: false
  property var folderPickerEntries: []
  property var folderPickerByFolder: ({})
  property var folderPickerGroups: ({})
  property bool folderPickerReady: false
  property bool folderPickerScanQueued: false
  property string folderPickerScanKey: ""
  function folderActivityByPath() {
    var latest = ({})
    var now = Date.now(), cutoff = now - 7 * 86400000
    if (folderUsageRefreshedAt <= 0 || folderUsageRefreshedAt > now + 60000 || now - folderUsageRefreshedAt > 7 * 86400000) return latest
    folderUsageRecords.forEach(function(record) {
      if (!record || typeof record !== "object" || typeof record.folder !== "string") return
      var at = Number(record.time)
      if (!isFinite(at) || at < cutoff || at > now + 60000) return
      latest[record.folder] = Math.max(Number(latest[record.folder]) || 0, at)
    })
    return latest
  }
  function folderPickerEntry(folder) { return folderPickerByFolder[folder] || null }
  function folderIsPinned(folder) {
    var entry = folderPickerEntry(folder)
    return entry ? !!entry.pinned : folderPins.indexOf(folder) >= 0
  }
  function folderManualHidden(entry) {
    if (!entry) return false
    var hidden = entry.hiddenAt
    var at = typeof hidden === "number" ? hidden
      : (typeof hidden === "string" && hidden.trim() !== "" ? Number(hidden) : NaN)
    return isFinite(at) && Number(entry.activity || 0) <= at
  }
  function isConstanceWorktree(folder) {
    return typeof folder === "string" && (folder === "/var/tmp/constance-worktrees" || folder.indexOf("/var/tmp/constance-worktrees/") === 0)
  }
  // The live plugin folder is never a project folder: a Constance job there
  // merges into the shell's watched code (job 1550 — an old goal's dir was the
  // plugin folder). Same rule as bin/scratch-root.mjs insidePluginsDir and
  // constance.mjs resolveDir: the plugin dir itself or anything under a
  // plugins dir (~/.config/omarchy/plugins, $XDG_CONFIG_HOME/omarchy/plugins,
  // or the plugins dir this plugin runs from).
  function isPluginFolder(folder) {
    if (typeof folder !== "string" || folder.charAt(0) !== "/") return false
    var norm = folder.replace(/\/+$/, "") || "/"
    if (/(^|\/)\.config\/omarchy\/plugins(\/|$)/.test(norm)) return true
    var roots = []
    var pd = String(root.pluginDir || "").replace(/\/+$/, "")
    if (pd !== "") {
      roots.push(pd)
      var parent = pd.substring(0, pd.lastIndexOf("/"))
      if (/(^|\/)plugins$/.test(parent)) roots.push(parent)
    }
    var home = String(root.home || "")
    if (home !== "") roots.push(home + "/.config/omarchy/plugins")
    var xdg = typeof Quickshell !== "undefined" && Quickshell.env ? String(Quickshell.env("XDG_CONFIG_HOME") || "") : ""
    if (xdg !== "") roots.push(xdg.replace(/\/+$/, "") + "/omarchy/plugins")
    for (var i = 0; i < roots.length; i++) {
      var r = roots[i]
      if (norm === r || norm.indexOf(r + "/") === 0) return true
    }
    return false
  }
  // bin/list-repos.sh's stdout as a clean list: trimmed, no empties, and never
  // the plugin folder (it is a git repo, so it can land in the recent list).
  function recentRepoList(text) {
    return String(text).split("\n").map(function(l) { return l.trim() }).filter(function(l) { return l !== "" && !isPluginFolder(l) })
  }
  // folder-picker.py scan's JSON as the picker's entry state: the plugin
  // folder (passed as --keep so it isn't folded into ~/.config) is dropped
  // here, so no list built on folderPickerEntries can ever offer it.
  function pickerScanEntries(data) {
    var entries = [], byFolder = ({}), groups = ({})
    if (data && Array.isArray(data.folders)) data.folders.forEach(function(entry) {
      if (!entry || typeof entry.folder !== "string" || entry.folder.charAt(0) !== "/") return
      if (isPluginFolder(entry.folder)) return
      entries.push(entry)
      byFolder[entry.folder] = entry
      groups[entry.folder] = entry.folder
      ;(entry.sources || []).forEach(function(source) { if (typeof source === "string") groups[source] = entry.folder })
    })
    return { entries: entries, byFolder: byFolder, groups: groups }
  }
  function folderDefaultHidden(entry) {
    if (!entry) return true
    if (entry.keep) return false
    if (entry.system) return !(entry.pinned || entry.picked || entry.restored)
    return !(entry.pinned || entry.picked || entry.project || entry.restored)
  }
  function folderEntryVisible(entry) { return !!entry && !isConstanceWorktree(entry.folder) && !folderManualHidden(entry) && !folderDefaultHidden(entry) }
  function folderCandidates() {
    var folders = squadRepos.filter(function(folder) { return !isConstanceWorktree(folder) && !isPluginFolder(folder) })
    function add(folder) {
      if (typeof folder === "string" && folder.charAt(0) === "/" && !isConstanceWorktree(folder) && !isPluginFolder(folder) && folders.indexOf(folder) < 0) folders.push(folder)
    }
    Object.keys(folderActivityByPath()).forEach(add)
    folderUsageRecords.forEach(function(record) { if (record && typeof record === "object") add(record.folder) })
    folderPins.forEach(add)
    root.folderRestored.forEach(add)
    Object.keys(hiddenFolderTimes).forEach(add)
    return folders
  }
  function refreshFolderPickerScan(force) {
    var candidates = folderCandidates()
    var key = candidates.join("\n")
    if (folderPickerScan.running) {
      if (force || key !== folderPickerScanKey) folderPickerScanQueued = true
      return
    }
    if (!force && folderPickerReady && key === folderPickerScanKey) return
    folderPickerScanKey = key
    folderPickerScan.command = ["python3", root.pluginDir + "/bin/folder-picker.py", "scan", "--keep", root.pluginDir, "--keep", root.home].concat(candidates)
    folderPickerScan.running = true
  }
  function ensureVisibleStartFolder() {
    if (isPluginFolder(squadRepo)) squadRepo = ""
    if (!agentHereOpen || squadNewName !== "" || squadRepo === root.home) return
    if (squadRepo !== "" && (squadRepos.indexOf(squadRepo) >= 0 || folderPickerByFolder[squadRepo])) return
    var folders = startFolderRepos()
    squadRepo = folders.length ? folders[0] : root.home
  }
  function startFolderRepos() {
    if (!folderPickerReady) return []
    var ranked = []
    folderPickerEntries.forEach(function(entry, index) {
      if (entry.folder === root.home) return
      if (folderEntryVisible(entry)) ranked.push({ entry: entry, index: index })
    })
    ranked.sort(function(a, b) {
      var aPinned = !!a.entry.pinned, bPinned = !!b.entry.pinned
      if (aPinned !== bPinned) return aPinned ? -1 : 1
      var recent = Number(b.entry.activity || 0) - Number(a.entry.activity || 0)
      return recent || a.index - b.index || a.entry.folder.localeCompare(b.entry.folder)
    })
    return ranked.map(function(item) { return item.entry.folder })
  }
  function hiddenFolderRepos() {
    if (!folderPickerReady) return []
    var ranked = []
    folderPickerEntries.forEach(function(entry, index) {
      if (isConstanceWorktree(entry.folder)) return
      if (entry.folder === root.home) return
      if (!folderEntryVisible(entry)) ranked.push({ entry: entry, index: index })
    })
    ranked.sort(function(a, b) {
      var recent = Number(b.entry.activity || 0) - Number(a.entry.activity || 0)
      return recent || a.index - b.index || a.entry.folder.localeCompare(b.entry.folder)
    })
    return ranked.map(function(item) { return item.entry.folder })
  }
  function runFolderPreferenceAction(args) {
    if (!folderPreferencesReady) { folderActionError = "Folder actions aren't ready yet."; return }
    if (folderPreferenceAction.running) { folderActionError = "A folder action is already running."; return }
    folderPreferenceAction.command = ["python3", root.pluginDir + "/bin/folder-preferences.py"].concat(args)
    folderPreferenceAction.running = true
  }
  function toggleFolderPin(folder) {
    runFolderPreferenceAction([folderIsPinned(folder) ? "unpin" : "pin", folder])
  }
  function hideFolder(folder) {
    var entry = folderPickerEntry(folder)
    var activity = entry ? Number(entry.activity || 0) : Number(folderActivityByPath()[folder]) || 0
    runFolderPreferenceAction(["hide", folder, String(activity)])
  }
  function restoreFolder(folder) {
    runFolderPreferenceAction(["restore", folder])
  }
  function folderUsageEntries(folder) {
    if (folderUsageRefreshedAt <= 0 || folderUsageRefreshedAt > Date.now() + 60000 || Date.now() - folderUsageRefreshedAt > 7 * 86400000) return []
    var totals = ({})
    folderUsageRecords.forEach(function(record) {
      if (!record || typeof record !== "object") return
      var group = root.folderPickerGroups[record.folder]
      if ((group === undefined ? record.folder : group) !== folder) return
      var id = String(record.agent || "")
      var amount = Number(record.amount), unit = id === "copilot" ? "AIC" : "tokens"
      if (!root.rawAgents.some(function(a) { return a.id === id }) || !isFinite(amount) || amount <= 0 || record.unit !== unit) return
      if (!totals[id]) totals[id] = { amount: 0, unit: unit }
      totals[id].amount += amount
    })
    var order = root.rawAgents.map(function(a) { return a.id })
    var ids = Object.keys(totals)
    var first = root.barAgent ? root.barAgent.id : ""
    ids.sort(function(a, b) {
      if (a === b) return 0
      if (a === first) return -1
      if (b === first) return 1
      if (a === "copilot") return -1
      if (b === "copilot") return 1
      var ai = order.indexOf(a), bi = order.indexOf(b)
      return (ai < 0 ? order.length : ai) - (bi < 0 ? order.length : bi) || a.localeCompare(b)
    })
    return ids.map(function(id) {
      var amount = totals[id].amount, unit = totals[id].unit
      var name = id
      for (var i = 0; i < root.rawAgents.length; i++) if (root.rawAgents[i].id === id) { name = root.rawAgents[i].name || id; break }
      var shortNames = { claude: "Claude", codex: "Codex", copilot: "Copilot", grok: "Grok", devin: "Devin", opencode: "OpenCode" }
      if (shortNames[id]) name = shortNames[id]
      var value
      if (unit === "AIC") value = (amount < 10 ? amount.toFixed(2) : amount.toFixed(1)).replace(/\.?0+$/, "")
      else if (amount >= 1000000) value = (amount / 1000000).toFixed(1).replace(/\.0$/, "") + "M"
      else if (amount >= 1000) value = (amount / 1000).toFixed(1).replace(/\.0$/, "") + "k"
      else value = String(Math.round(amount))
      return { id: id, text: name + " " + value + (unit === "AIC" ? " AIC" : "") }
    })
  }
  function refreshFolderUsage() {
    if (!folderUsageRefresh.running) folderUsageRefresh.running = true
    if (!folderPreferencesRead.running) folderPreferencesRead.running = true
    refreshFolderPickerScan(true)
  }
  function toggleAgentHere() {
    agentHereOpen = !agentHereOpen
    if (agentHereOpen) {
      root.addOpen = false; root.settingsOpen = false; root.constanceOpen = false; root.welcomeOpen = false; root.weeklyOpen = false
      squadRepo = ""; squadNewName = ""
      if (!repoLister.running) repoLister.running = true
      if (!zenityCheck.running) zenityCheck.running = true
      refreshFolderUsage()
    }
  }
  readonly property bool agentHereReady: squadRepo !== "" || squadNewName !== "" || agentHereOpen
  function agentHereCommand() {
    var env = squadNewName !== "" ? "AGENT_NEW=" + squadNewName : "AGENT_DIR=" + (squadRepo !== "" ? squadRepo : root.home)
    return ["omarchy-launch-tui", "--app-id=org.omarchy.agent", "env", env, "bash", root.pluginDir + "/bin/agent-here.sh"]
  }
  // Start runs the launcher through bin/launch-wait.sh, which confirms a window of the agent app-id really appeared (on any
  // workspace). The panel closes only then; if it fails, the reason shows in the panel instead of nothing happening.
  property string agentHereError: ""
  property bool agentHereStarting: false
  function launchAgentHere() {
    if (!agentHereReady || agentLauncher.running) return
    agentHereError = ""
    agentHereStarting = true
    agentLauncher.command = ["bash", root.pluginDir + "/bin/launch-wait.sh", "org.omarchy.agent", "12"].concat(agentHereCommand())
    agentLauncher.running = true
  }
  Process {
    id: agentLauncher
    running: false
    stderr: StdioCollector { id: agentLauncherErr }
    onExited: function(code) {
      root.agentHereStarting = false
      if (code === 0) root.close()
      else root.agentHereError = String(agentLauncherErr.text).trim() || ("The terminal didn't open (exit " + code + ").")
    }
  }

  // Folder picker: shared state for picking where an agent runs — recent repos
  // (bin/list-repos.sh finds them), a picked repo folder, or a new project name.
  property var squadRepos: []
  property string squadRepo: ""
  property string squadNewName: ""
  property bool squadZenity: false
  Process {
    id: repoLister
    command: ["bash", root.pluginDir + "/bin/list-repos.sh"]
    stdout: StdioCollector {
      onStreamFinished: {
        var list = pickersLogic.recentRepoList(text)
        root.squadRepos = list
        if (pickersLogic.isPluginFolder(root.squadRepo)) root.squadRepo = ""
        if (root.squadRepo === "" && root.squadNewName === "" && list.length > 0) root.squadRepo = list[0]   // the last one used
        root.refreshFolderPickerScan(true)
        root.ensureVisibleStartFolder()
      }
    }
  }
  Process {
    id: folderUsageRefresh
    command: ["python3", root.pluginDir + "/bin/folder-usage.py"]
    stderr: StdioCollector { id: folderUsageRefreshErr }
    onExited: function(code) {
      if (code !== 0) {
        console.warn("usage-tabs: folder usage refresh failed: " + String(folderUsageRefreshErr.text).trim())
        root.folderActionError = ("Folder usage refresh failed: " + String(folderUsageRefreshErr.text).trim()).slice(0, 120)
      } else {
        root.folderActionError = ""
      }
    }
  }
  Process {
    id: folderPreferencesRead
    command: ["python3", root.pluginDir + "/bin/folder-preferences.py", "list"]
    stdout: StdioCollector { id: folderPreferencesOutput }
    stderr: StdioCollector { id: folderPreferencesReadErr }
    onExited: function(code) {
      if (code !== 0) {
        root.folderPreferencesReady = false
        root.folderActionError = "Folder preferences couldn't be read."
        console.warn("usage-tabs: folder preferences couldn't be read: " + String(folderPreferencesReadErr.text).trim())
        return
      }
      try {
        var data = JSON.parse(String(folderPreferencesOutput.text || ""))
        if (!data || !Array.isArray(data.pinned) || !data.hidden || typeof data.hidden !== "object" || Array.isArray(data.hidden))
          throw new Error("invalid preferences")
        if (data.pinned.some(function(folder) { return typeof folder !== "string" || folder.charAt(0) !== "/" }))
          throw new Error("invalid pinned folder path")
        var hidden = ({})
        Object.keys(data.hidden).forEach(function(folder) {
          var at = Number(data.hidden[folder])
          if (folder.charAt(0) !== "/" || !isFinite(at) || at < 0) throw new Error("invalid hidden folder")
          hidden[folder] = at
        })
        var restored = []
        if (data.restored !== undefined) {
          if (!Array.isArray(data.restored)) throw new Error("invalid restored folders")
          data.restored.forEach(function(folder) {
            if (typeof folder !== "string" || folder.charAt(0) !== "/") throw new Error("invalid restored folder path")
            if (restored.indexOf(folder) < 0) restored.push(folder)
          })
        }
        root.folderPins = data.pinned
        root.folderRestored = restored
        root.hiddenFolderTimes = hidden
        root.folderPreferencesReady = true
        root.folderActionError = ""
        root.refreshFolderPickerScan(true)
        root.ensureVisibleStartFolder()
      } catch (e) {
        root.folderPreferencesReady = false
        root.folderActionError = "Folder preferences couldn't be parsed."
        console.warn("usage-tabs: folder preferences couldn't be parsed: " + String(e))
      }
    }
  }
  Process {
    id: folderPreferenceAction
    command: []
    running: false
    stderr: StdioCollector { id: folderPreferenceActionErr }
    onExited: function(code) {
      if (code !== 0) {
        root.folderActionError = "Folder update failed: " + (String(folderPreferenceActionErr.text).trim() || "exit " + code)
        console.warn("usage-tabs: folder preference update failed: " + String(folderPreferenceActionErr.text).trim())
      } else {
        root.folderActionError = ""
        if (!folderPreferencesRead.running) folderPreferencesRead.running = true
      }
    }
  }
  Process {
    id: folderPickerScan
    command: []
    running: false
    stdout: StdioCollector { id: folderPickerScanOut }
    stderr: StdioCollector { id: folderPickerScanErr }
    onExited: function(code) {
      root.folderPickerScanQueued = false
      if (code !== 0) {
        console.warn("usage-tabs: folder picker scan failed: " + String(folderPickerScanErr.text).trim())
        root.folderActionError = ("Folder scan failed: " + String(folderPickerScanErr.text).trim()).slice(0, 120)
      } else {
        try {
          var data = JSON.parse(String(folderPickerScanOut.text || ""))
          if (!data || !Array.isArray(data.folders)) throw new Error("invalid folder picker scan")
          var scanned = pickersLogic.pickerScanEntries(data)
          root.folderPickerEntries = scanned.entries
          root.folderPickerByFolder = scanned.byFolder
          root.folderPickerGroups = scanned.groups
          root.folderPickerReady = true
          root.folderActionError = ""
          root.ensureVisibleStartFolder()
        } catch (e) {
          root.folderPickerReady = false
          root.folderActionError = ("Folder scan couldn't be parsed: " + String(e)).slice(0, 120)
          console.warn("usage-tabs: folder picker scan couldn't be parsed: " + String(e))
        }
      }
      if (root.folderPickerScanQueued) root.refreshFolderPickerScan(true)
    }
  }
  FileView {
    path: (Quickshell.env("XDG_STATE_HOME") || root.home + "/.local/state") + "/omarchy/agent-usage-tabs/folder-usage.json"
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: {
      try {
        var data = JSON.parse(String(text() || ""))
        root.folderUsageRecords = Array.isArray(data.records) ? data.records : []
        root.folderUsageRefreshedAt = Number(data.refreshedAt) || 0
        root.refreshFolderPickerScan(true)
        root.ensureVisibleStartFolder()
      } catch (e) {
        root.folderUsageRecords = []
        root.folderUsageRefreshedAt = 0
        root.refreshFolderPickerScan(true)
        root.ensureVisibleStartFolder()
      }
    }
    onLoadFailed: { root.folderUsageRecords = []; root.folderUsageRefreshedAt = 0; root.refreshFolderPickerScan(true) }
  }
  Process { id: zenityCheck; command: ["bash", "-c", "command -v zenity >/dev/null"]; onExited: function(code) { root.squadZenity = code === 0 } }
  Process {
    id: folderBrowser
    command: ["zenity", "--file-selection", "--directory", "--title=Choose a folder", "--filename=" + root.home + "/Projects/"]
    // A folder picked here joins the list (selected, with its check mark), so the pick is visible and Start/Run are ready.
    stdout: StdioCollector { onStreamFinished: { var p = String(text).trim(); if (p !== "") {
      if (pickersLogic.isPluginFolder(p)) { root.folderActionError = "That folder is the live plugin; pick a project folder instead."; return }
      if (root.squadRepos.indexOf(p) < 0) root.squadRepos = [p].concat(root.squadRepos)
      root.squadRepo = p; root.squadNewName = ""
      root.refreshFolderPickerScan(true)
      root.ensureVisibleStartFolder() } } }
  }
  Process {
    id: nameAsker
    command: ["zenity", "--entry", "--title=New project", "--text=Name for the new project (made in ~/Projects with git set up):"]
    stdout: StdioCollector { onStreamFinished: { var n = String(text).trim(); if (n !== "" && n.indexOf("/") < 0 && n.charAt(0) !== ".") { root.squadNewName = n; root.squadRepo = "" } } }
  }
}
