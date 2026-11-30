import QtQuick
import Quickshell
import Quickshell.Io

// The panel's data IO: the FileViews that read data.json, the Antigravity
// surprise state and the panel's settings.json; the Processes that write
// settings answers, export CSV, play sounds, mark the surprise state, send the
// test notification and run the collector (bin/collect.mjs); and the Timers
// that refresh on the settings interval, tick the reset flash and expire
// passed resets. Extracted verbatim from Panel.qml lines 1641-1778 (the
// "// ---- data" section); `root` is the Panel it belongs to.
//
// The caller must pass:
//   root: the Panel (required property) — every root.* reference below
//         (dataPath, antigravitySurprisePath, home, pluginDir, setting(),
//         refreshNow(), expireResets(), maybeShowWelcome(), autoCelebrate(),
//         checkAntigravitySurprise(), opened, anyFlashing, nowMs, flashNow,
//         rawAgents, weekly, userSettings, pendingOrder, settingsLoaded,
//         pluginVersion, dataGeneratedAt, lastResetSeen, resetsPrimed,
//         detectedSurpriseAt, detectedSurpriseWhileOpen, csvExportStatus,
//         resetSound, resetVolume) resolves on it and stays in Panel.qml.
//
// The Process objects were Panel.qml ids; they are re-exposed as aliases so
// Panel.qml code that still names them can be rewired to dataIO.<id>:
// settingsWriter, csvExporter, surpriseStateWriter, testNotifier, collector.
// soundTester and the StdioCollectors are only used inside this file.
Item {
  id: dataIO

  // The Panel this data IO belongs to (replaces the `root` id in Panel.qml).
  required property var root

  // One calm line when a settings write fails; '' after the next good save.
  // Surfaced from here (dataIO.settingsWriteError) — the Panel only wires the writer.
  property string settingsWriteError: ""

  // One calm line for a failure that has no status line of its own (the
  // Antigravity surprise-state write); '' after the next good run. Read-only
  // to everyone else: setLastError() is the only writer.
  readonly property string lastError: ""
  function setLastError(s) { lastError = s }

  property alias settingsWriter: settingsWriter
  property alias csvExporter: csvExporter
  property alias surpriseStateWriter: surpriseStateWriter
  property alias testNotifier: testNotifier
  property alias collector: collector

  // ------------------------------------------------------------------ data
  FileView {
    path: root.dataPath
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: {
      try {
        var d = JSON.parse(String(text() || ""))
        root.flashNow = Date.now()
        root.pluginVersion = d && d.version ? String(d.version) : ""
        root.rawAgents = d && Array.isArray(d.agents) ? d.agents : []
        root.weekly = d && d.weekly && typeof d.weekly === "object" ? d.weekly : ({})
        root.dataGeneratedAt = d && Number(d.generatedAt) > 0 ? Number(d.generatedAt) : 0
        root.expireResets()
        // A reset the collector flagged since the last load -> celebrate. The first
        // load only records what is already there (no pop-up when the shell starts).
        var seen = root.lastResetSeen, fresh = []
        var firstOrdinaryReset = ""
        root.rawAgents.forEach(function(a) {
          var t = Number(a.resetAt || 0)
          if (root.resetsPrimed && t > Number(seen[a.id] || 0) && Date.now() - t < 8000) {
            fresh.push(a.id)
            if (a.id === "antigravity" && a.resetKind === "surprise") {
              root.detectedSurpriseAt = t
              root.detectedSurpriseWhileOpen = root.opened
            } else if (firstOrdinaryReset === "") firstOrdinaryReset = a.id
          }
          if (t > Number(seen[a.id] || 0)) seen[a.id] = t
        })
        root.resetsPrimed = true
        if (root.detectedSurpriseAt > 0 && root.detectedSurpriseWhileOpen) Qt.callLater(root.checkAntigravitySurprise)
        if (firstOrdinaryReset !== "") Qt.callLater(function() { root.autoCelebrate(firstOrdinaryReset) })
      } catch (e) { root.rawAgents = []; root.weekly = ({}) }
    }
    onLoadFailed: { root.rawAgents = []; root.weekly = ({}) }
  }

  FileView {
    path: root.antigravitySurprisePath
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: {
      try { root.antigravitySurpriseState = JSON.parse(String(text() || "")) }
      catch (e) { root.antigravitySurpriseState = null }
      Qt.callLater(root.checkAntigravitySurprise)
    }
    onLoadFailed: root.antigravitySurpriseState = null
  }

  FileView {
    path: (Quickshell.env("XDG_STATE_HOME") || root.home + "/.local/state") + "/omarchy/agent-usage-tabs/settings.json"
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: {
      try { var d = JSON.parse(String(text() || "")); root.userSettings = d && typeof d === "object" && !Array.isArray(d) ? d : ({}); root.pendingOrder = null }
      catch (e) { root.userSettings = ({}) }
      root.settingsLoaded = true
      Qt.callLater(root.maybeShowWelcome)
    }
    onLoadFailed: { root.userSettings = ({}); root.settingsLoaded = true; Qt.callLater(root.maybeShowWelcome) }
  }

  Process {
    id: settingsWriter
    running: false
    stderr: StdioCollector { id: settingsWriterErr }
    onExited: function(code) {
      if (code === 0) { settingsWriteError = ""; return }
      var first = ""
      var lines = String(settingsWriterErr.text || "").split("\n")
      for (var i = 0; i < lines.length; i++) {
        var t = lines[i].trim()
        if (t !== "") { first = t.slice(0, 120); break }
      }
      settingsWriteError = first !== ""
        ? "Couldn't save that setting: " + first
        : "Couldn't save that setting (exit " + code + ")"
      console.warn("usage-tabs: " + settingsWriteError)
    }
  }

  Process {
    id: csvExporter
    running: false
    stdout: StdioCollector { id: csvExporterOut }
    stderr: StdioCollector { id: csvExporterErr }
    onExited: function(code) {
      var line = code === 0 ? String(csvExporterOut.text || "").trim() : String(csvExporterErr.text || "").trim()
      root.csvExportStatus = line !== "" ? line : (code === 0 ? "Exported." : "Export failed.")
    }
  }

  // Plays the cha-ching once at the chosen volume (the gear's play button).
  Process {
    id: soundTester
    running: false
  }
  Process {
    id: surpriseStateWriter
    running: false
    onExited: function(code) {
      if (code === 0) { setLastError(""); return }
      setLastError("Couldn't mark Antigravity's surprise celebration as played.")
      console.warn("usage-tabs: couldn't mark Antigravity's surprise celebration as played")
    }
  }
  Process {
    id: testNotifier
    running: false
  }
  function playTest(clip) {
    var cmd = ["node", root.pluginDir + "/bin/play-sound.mjs", String(root.resetVolume)]
    if (clip) cmd.push(root.pluginDir + "/sounds/" + clip)
    soundTester.command = cmd
    soundTester.running = true
  }

  Process {
    id: collector
    running: false
    command: ["node", root.pluginDir + "/bin/collect.mjs", "--notify", String(root.setting("notifyThreshold", 95)), "--volume", String(root.resetSound ? root.resetVolume : 0)]
  }

  Timer {
    interval: Math.max(60, Number(root.setting("refreshIntervalSec", 300))) * 1000
    running: true
    repeat: true
    triggeredOnStart: true
    onTriggered: root.refreshNow()
  }

  // Ticks only while some chip is flashing, so it costs nothing otherwise.
  Timer {
    interval: 500
    running: root.anyFlashing
    repeat: true
    onTriggered: root.flashNow = Date.now()
  }

  Timer {
    interval: 30000
    running: root.opened
    repeat: true
    onTriggered: { root.nowMs = Date.now(); root.expireResets() }
  }

  // The bar number and chips clear right at a reset even while the panel is closed.
  Timer {
    interval: 30000
    running: true
    repeat: true
    onTriggered: root.expireResets()
  }
}
