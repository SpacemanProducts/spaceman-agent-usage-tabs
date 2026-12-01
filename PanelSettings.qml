import QtQuick
import QtQuick.Controls
import Quickshell.Io
import qs.Commons
import qs.Ui
import "panel/widgets"

// Settings view: the gear panel's switches, tab visibility, order reset and CSV export.
// Extracted verbatim from Panel.qml so it can be reviewed and reused on its own.
Column {
  id: settingsView

  // The panel root, passed in by the parent (replaces the Panel.qml `root` id).
  property var root
  // The CSV export Process, still owned by Panel.qml (replaces the `csvExporter` id).
  property var csvExporter
  // One calm line when an on-demand plan re-check exits non-zero.
  property string planRecheckError: ""

  // plan-recheck drops the marker collect.mjs watches, then the collector run
  // re-reads every plan now. Same --notify/--volume args the panel's own
  // collector Process uses (PanelDataIO.qml).
  function planRecheckCommand() {
    return ["sh", "-c", 'node "$1"/bin/constance.mjs plan-recheck && node "$1"/bin/collect.mjs --notify ' + String(root.setting("notifyThreshold", 95)) + ' --volume ' + String(root.resetSound ? root.resetVolume : 0), "sh", root.pluginDir]
  }

  // Sandbox access switches read the raw settings.json arrays (constanceKeyringAgents,
  // constanceBrainUnsandboxed); the FileView reloads userSettings after each write.
  function keyringAgents() { var l = root.userSettings.constanceKeyringAgents; return Array.isArray(l) ? l : [] }
  function unsandboxedBrains() { var l = root.userSettings.constanceBrainUnsandboxed; return Array.isArray(l) ? l : [] }
  function toggleKeyringAgent(id) { root.writeSetting(["constanceKeyringAgent", id, keyringAgents().indexOf(id) >= 0 ? "false" : "true"]) }
  // Per-agent keyring login (constanceKeyringLogin, an object like {copilot: true}).
  function keyringLogin() { var o = root.userSettings.constanceKeyringLogin; return o && typeof o === "object" && !Array.isArray(o) ? o : {} }
  function toggleKeyringLogin(id) { root.writeSetting(["constanceKeyringLogin", id, keyringLogin()[id] === true ? "false" : "true"]) }
  function toggleBrainUnsandboxed(id) {
    var l = unsandboxedBrains().slice()
    var i = l.indexOf(id)
    if (i >= 0) l.splice(i, 1); else l.push(id)
    root.writeSetting(["constanceBrainUnsandboxed", JSON.stringify(l)])
  }

  // Constance's Claude-worker opt-in is a plain boolean in settings.json
  // (constanceClaudeWorker); read raw like the arrays above, no Panel.qml property.
  readonly property bool claudeWorker: root.userSettings.constanceClaudeWorker === true

  // Constance's tuning knobs live only in settings.json
  // (docs/settings-reference.md); read raw like claudeWorker above. Unset shows
  // the default the code applies.
  readonly property bool selfMergeSetting: root.userSettings.constanceSelfMerge !== false
  readonly property bool autoLandSetting: root.userSettings.constanceAutoLand !== false
  function settingsNumber(key, fallback, min, max) {
    var raw = root.userSettings[key]
    if (raw === undefined || raw === null || raw === "") return fallback
    var n = Number(raw)
    return isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
  }
  // 0 means unset: each agent's own published copy cap applies (constance-ramp.mjs).
  readonly property int maxCopiesSetting: {
    var raw = root.userSettings.constanceMaxCopies
    var n = raw === undefined || raw === null || raw === "" ? NaN : Number(raw)
    return isFinite(n) && Math.floor(n) === n && n >= 1 && n <= 10 ? n : 0
  }
  readonly property real laneCostSetting: settingsNumber("constanceLaneCost", 0.08, 0.01, 0.5)
  readonly property int maxLanesSetting: Math.floor(settingsNumber("constanceMaxLanes", 4, 0, 10))
  readonly property var effortValues: ["low", "medium", "high", "xhigh", "max"]
  function effortOrEmpty(v) {
    var s = String(v === undefined || v === null ? "" : v).trim().toLowerCase()
    return effortValues.indexOf(s) >= 0 ? s : ""
  }
  readonly property string brainEffortSetting: effortOrEmpty(root.userSettings.constanceBrainEffort)
  readonly property string workerEffortSetting: effortOrEmpty(root.userSettings.constanceWorkerEffort)
  readonly property var sandboxLevelsSetting: Array.isArray(root.userSettings.constanceSandboxLevels) ? root.userSettings.constanceSandboxLevels : []
  // One calm line for the C levels CLI's list: how many entries relax Strict.
  readonly property string sandboxLevelsSummary: {
    var list = sandboxLevelsSetting, relaxed = 0
    for (var i = 0; i < list.length; i++) {
      var e = list[i]
      if (e && typeof e === "object" && e.level !== undefined && e.level !== "strict") relaxed++
    }
    if (list.length === 0) return "Strict for every agent and project"
    if (relaxed === 0) return list.length + (list.length === 1 ? " entry, all Strict" : " entries, all Strict")
    return relaxed + " of " + list.length + " entries relax the sandbox"
  }

  visible: root.settingsOpen
  width: parent.width
  spacing: Style.space(8)

  // A setting that failed to save: one calm line, never a card.
  Text {
    width: parent.width
    visible: root.settingsWriteError !== ""
    wrapMode: Text.WordWrap
    text: root.settingsWriteError
    color: root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
  }
  PanelSectionHeader { width: parent.width; text: "START" }
  SettingSwitch {
    width: parent.width
    label: "Skip permission prompts"
    checked: root.skipPermissions
    onToggled: root.writeSetting(["skipPermissions", String(!root.skipPermissions)])
  }

  PanelSectionHeader { width: parent.width; text: "DISPLAY" }
  SettingSwitch {
    width: parent.width
    label: "Hide agents that aren't installed"
    checked: root.hideUninstalled
    onToggled: root.writeSetting(["hideUninstalledAgents", String(!root.hideUninstalled)])
  }
  SettingSwitch {
    width: parent.width
    label: "Show unused models"
    checked: root.showUnusedModels
    onToggled: root.writeSetting(["showUnusedModels", String(!root.showUnusedModels)])
  }

  PanelSectionHeader { width: parent.width; text: "ALERTS" }
  SettingSwitch {
    width: parent.width
    label: "Write a handoff note near the limit"
    checked: root.handoffNote
    onToggled: root.writeSetting(["handoffNote", String(!root.handoffNote)])
  }
  SettingSwitch {
    width: parent.width
    label: "Angry robot when a limit is used up"
    checked: root.angryRobot
    onToggled: root.writeSetting(["angryRobot", String(!root.angryRobot)])
  }

  PanelSectionHeader { width: parent.width; text: "RESET CELEBRATION" }
  SettingSwitch {
    width: parent.width
    label: "Reset animation"
    checked: root.resetAnimation
    onToggled: root.writeSetting(["resetAnimation", String(!root.resetAnimation)])
  }
  SettingSwitch {
    width: parent.width
    label: "Open panel on reset"
    checked: root.autoOpenOnReset
    onToggled: root.writeSetting(["autoOpenOnReset", String(!root.autoOpenOnReset)])
  }
  SettingSwitch {
    width: parent.width
    label: "Reset sound"
    checked: root.resetSound
    onToggled: root.writeSetting(["resetSound", String(!root.resetSound)])
  }
  VolumeRow {
    width: parent.width
    enabled: root.resetSound
    volume: root.resetVolume
    onStep: function(delta) { root.writeSetting(["volume", String(Math.max(0, Math.min(100, root.resetVolume + delta)))]) }
    onPlay: root.playTest()
  }
  // Replays each kind of celebration on demand.
  Flow {
    width: parent.width
    spacing: Style.space(8)
    Repeater {
      model: root.testButtons
      Rectangle {
        required property var modelData
        width: testLabel.implicitWidth + Style.space(24)
        height: testLabel.implicitHeight + Style.space(14)
        radius: Style.cornerRadius
        color: testArea.containsMouse ? root.track : "transparent"
        border.width: 1
        border.color: root.foreground
        Text {
          id: testLabel
          anchors.centerIn: parent
          textFormat: Text.PlainText
          text: modelData.text
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.body
        }
        MouseArea {
          id: testArea
          anchors.fill: parent
          hoverEnabled: true
          cursorShape: Qt.PointingHandCursor
          onClicked: root.pressTest(modelData)
        }
      }
    }
  }

  PanelSectionHeader { width: parent.width; text: "TABS" }
  // One switch per agent, two to a row to keep the menu short. Reorder by dragging the chips.
  Flow {
    width: parent.width
    spacing: Style.space(16)
    Repeater {
      model: root.allOrdered
      SettingSwitch {
        required property var modelData
        width: (settingsView.width - Style.space(16)) / 2
        label: modelData.name + (modelData.installed === false ? " (not installed)" : "")
        // Only an installed agent can be hidden by choice; an uninstalled
        // one follows "Hide agents that aren't installed".
        enabled: modelData.installed !== false
        checked: root.isShownTab(modelData)
        onToggled: root.writeSetting(["hidden", modelData.id, String(root.isShownTab(modelData))])
      }
    }
  }
  // Restores the default order: Claude Code, Antigravity, Grok, Codex, and the rest.
  Rectangle {
    width: resetOrderLabel.implicitWidth + Style.space(24)
    height: resetOrderLabel.implicitHeight + Style.space(14)
    radius: Style.cornerRadius
    color: resetOrderArea.containsMouse ? root.track : "transparent"
    border.width: 1
    border.color: root.foreground
    Text {
      id: resetOrderLabel
      anchors.centerIn: parent
      textFormat: Text.PlainText
      text: "Reset order"
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.body
    }
    MouseArea { id: resetOrderArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: root.resetOrder() }
    PanelToolTip { visible: resetOrderArea.containsMouse; text: "Back to Claude Code, Antigravity, Grok, Codex, and the rest"; fontFamily: root.fontFamily }
  }
  Text {
    width: parent.width
    textFormat: Text.PlainText
    text: "Drag a chip to reorder; the first tab becomes Omarchy's default agent. A tab you hide stays hidden until you show it again. Agents you install later appear automatically, at the end."
    color: root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
    wrapMode: Text.WordWrap
  }
  // On-demand plan detection re-check: drops the marker collect.mjs watches,
  // then runs the collector so every plan is re-read now. Child of this
  // Column, never a direct child of KeyboardPanel.
  Process {
    id: planRecheck
    running: false
    environment: root.constanceInstanceEnv()
    onExited: function(code) {
      settingsView.planRecheckError = code === 0 ? "" : "Re-check didn't work (exit " + code + ")."
    }
  }
  // Small caption text button, same style as "Refresh models" in PanelAgentDetail.qml.
  Text {
    id: planRecheckLabel
    textFormat: Text.PlainText
    text: planRecheck.running ? "Re-checking…" : "Re-check plans"
    color: planRecheckArea.containsMouse && !planRecheck.running ? root.foreground : root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
    MouseArea {
      id: planRecheckArea
      anchors.fill: parent
      hoverEnabled: true
      cursorShape: Qt.PointingHandCursor
      enabled: !planRecheck.running
      onClicked: {
        settingsView.planRecheckError = ""
        planRecheck.command = settingsView.planRecheckCommand()
        planRecheck.running = true
      }
    }
  }
  Text {
    visible: settingsView.planRecheckError !== ""
    width: parent.width
    textFormat: Text.PlainText
    text: settingsView.planRecheckError
    color: root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
    wrapMode: Text.WordWrap
  }
  // Each agent's detected plan, one line each; when detection can't tell the
  // tiers apart the candidates get chips that save constancePlanPick.
  Repeater {
    model: root.allOrdered.filter(function(a) { return a && a.planDetect && typeof a.planDetect === "object" })
    PanelPlanPick {
      required property var modelData
      width: settingsView.width
      root: settingsView.root
      agent: modelData
    }
  }
  PanelSectionHeader { width: parent.width; text: "CONSTANCE" }
  PanelDoctorCard {
    width: parent.width
    root: settingsView.root
    pluginDir: root.pluginDir
  }
  SettingSwitch {
    width: parent.width
    label: "Claude may work as a worker"
    subtitle: "Off by default. On lets Claude take worker jobs on your paid plan, sandboxed like the others."
    checked: settingsView.claudeWorker
    onToggled: root.writeSetting(["constanceClaudeWorker", String(!settingsView.claudeWorker)])
  }
  SettingSwitch {
    width: parent.width
    label: "Clean copy jobs self-merge"
    subtitle: "On: a copy job whose guard is clean and whose diff stays inside its allowed files merges itself once the project's tests pass. Off: every job waits for your review."
    checked: settingsView.selfMergeSetting
    onToggled: root.writeSetting(["constanceSelfMerge", String(!settingsView.selfMergeSetting)])
  }
  SettingSwitch {
    width: parent.width
    label: "Finished copies land themselves"
    subtitle: "On: a finished copy lands by itself when the guard is clean, the diff is inside its allowed files and the affected tests pass. Off: landing always waits for review."
    checked: settingsView.autoLandSetting
    onToggled: root.writeSetting(["constanceAutoLand", String(!settingsView.autoLandSetting)])
  }
  SettingStepper {
    width: parent.width
    label: "Copies at once, all agents"
    subtitle: "Auto keeps each agent's own published limit (Devin 20, a configured ceiling; Kilo 2, the rest 1). A number lowers every copy-capable agent together; per-agent limits are on the Constance board."
    valueText: settingsView.maxCopiesSetting > 0 ? String(settingsView.maxCopiesSetting) : "Auto"
    onStep: function(delta) {
      var n = Math.max(1, Math.min(20, (settingsView.maxCopiesSetting || 1) + delta))
      root.writeSetting(["maxCopies", String(n)])
    }
  }
  SettingStepper {
    width: parent.width
    label: "Extra backlog lanes"
    subtitle: "Read-only lanes she may run while the week is behind pace. 0–10; the default is 4."
    stepSize: 1
    valueText: String(settingsView.maxLanesSetting)
    onStep: function(delta) {
      var n = Math.max(0, Math.min(10, settingsView.maxLanesSetting + delta))
      root.writeSetting(["constanceMaxLanes", String(n)])
    }
  }
  SettingStepper {
    width: parent.width
    label: "Backlog lane cost"
    subtitle: "The share of a session one extra backlog lane is assumed to use when pacing decides how many lanes fit. The default is 8%."
    stepSize: 0.01
    valueText: String(Math.round(settingsView.laneCostSetting * 10000) / 100) + "%"
    onStep: function(delta) {
      var n = Math.round((settingsView.laneCostSetting + delta) * 100) / 100
      n = Math.min(0.5, Math.max(0.01, n))
      root.writeSetting(["constanceLaneCost", String(n)])
    }
  }
  EffortPicker {
    width: parent.width
    panelRoot: settingsView.root
    label: "Brain effort — Antigravity"
    subtitle: "Reasoning effort for her brain steps when the brain is Antigravity (agy --effort). Auto keeps agy's own default."
    effort: settingsView.brainEffortSetting
    onPicked: function(e) { root.writeSetting(["constanceBrainEffort", e]) }
  }
  EffortPicker {
    width: parent.width
    panelRoot: settingsView.root
    label: "Worker effort — Antigravity"
    subtitle: "Reasoning effort for Antigravity worker launches (agy --effort). Auto keeps agy's own default."
    effort: settingsView.workerEffortSetting
    onPicked: function(e) { root.writeSetting(["constanceWorkerEffort", e]) }
  }
  Text {
    width: parent.width
    textFormat: Text.PlainText
    text: "Sandbox levels: " + settingsView.sandboxLevelsSummary
    color: root.foreground
    font.family: root.fontFamily
    font.pixelSize: Style.font.body
    wrapMode: Text.WordWrap
  }
  Text {
    width: parent.width
    textFormat: Text.PlainText
    text: "Set per agent and project with `constance levels` (C levels set / show). Strict is the default; Extended and Host weaken the sandbox."
    color: root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
    wrapMode: Text.WordWrap
  }
  PanelSectionHeader { width: parent.width; text: "DEVIN" }
  SettingSwitch {
    width: parent.width
    label: "Devin may use my plan quota"
    subtitle: "Off: after the free model windows end, Devin stops working. On: Devin keeps working on your Devin plan quota, only while its limits can be read."
    checked: root.devinPlanQuota
    onToggled: root.writeSetting(["constanceDevinPlanQuota", String(!root.devinPlanQuota)])
  }
  PanelSectionHeader { width: parent.width; text: "SANDBOX ACCESS" }
  // Constance's sandbox escapes, all off until the owner flips one: a keyring
  // agent's login lives in the desktop keyring (the secrets-only D-Bus proxy can
  // read every stored secret), and a brain agent's steps would run on the host.
  Repeater {
    model: [
      { agent: "copilot", label: "Copilot may use the desktop keyring" },
      { agent: "cursor", label: "Cursor may use the desktop keyring" },
      { agent: "antigravity", label: "Antigravity may use the desktop keyring" }
    ]
    SettingSwitch {
      required property var modelData
      width: settingsView.width
      label: modelData.label
      subtitle: "Opens every stored secret to that agent's sandbox. Off by default."
      checked: settingsView.keyringAgents().indexOf(modelData.agent) >= 0
      onToggled: settingsView.toggleKeyringAgent(modelData.agent)
    }
  }
  // The safer path: the host reads only that agent's one login into a private
  // 0600 job file (or variable) and deletes it after; no keyring, no bus inside.
  Repeater {
    model: [
      { agent: "copilot", label: "Copilot: pass only its own login into the sandbox" },
      { agent: "cursor", label: "Cursor: pass only its own login into the sandbox" },
      { agent: "antigravity", label: "Antigravity: pass only its own login into the sandbox" }
    ]
    SettingSwitch {
      required property var modelData
      width: settingsView.width
      label: modelData.label
      subtitle: "Safer: reads that one login on the host into a private file for the job and deletes it after; the sandbox never sees the keyring. Off by default."
      checked: settingsView.keyringLogin()[modelData.agent] === true
      onToggled: settingsView.toggleKeyringLogin(modelData.agent)
    }
  }
  // Honest status: these logins were built from docs/binary reading
  // (research job 1374), never exercised against a real keyring.
  Text {
    width: settingsView.width
    wrapMode: Text.WordWrap
    text: "Antigravity, Copilot and Cursor logins have never run against a real keyring."
    color: settingsView.root.dim
    font.family: settingsView.root.fontFamily
    font.pixelSize: Style.font.caption
  }
  Repeater {
    model: [
      { agent: "grok", label: "Grok brain may run outside the sandbox" },
      { agent: "codex", label: "Codex brain may run outside the sandbox" },
      { agent: "copilot", label: "Copilot brain may run outside the sandbox" }
    ]
    SettingSwitch {
      required property var modelData
      width: settingsView.width
      label: modelData.label
      subtitle: "Runs Constance's brain steps for that agent on the host, outside the sandbox. Off by default."
      checked: settingsView.unsandboxedBrains().indexOf(modelData.agent) >= 0
      onToggled: settingsView.toggleBrainUnsandboxed(modelData.agent)
    }
  }

  PanelSectionHeader { width: parent.width; text: "DATA" }
  Column {
    width: parent.width
    spacing: Style.space(4)
    Item {
      width: parent.width
      height: Math.max(exportLabel.implicitHeight, exportBtn.implicitHeight)
      Text {
        id: exportLabel
        anchors.verticalCenter: parent.verticalCenter
        width: parent.width - exportBtn.width - Style.space(12)
        textFormat: Text.PlainText
        text: "Export usage history (CSV)"
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
      }
      Rectangle {
        id: exportBtn
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        width: exportBtnLabel.implicitWidth + Style.space(24)
        height: exportBtnLabel.implicitHeight + Style.space(12)
        radius: Style.cornerRadius
        color: exportArea.containsMouse && !csvExporter.running ? root.track : "transparent"
        border.width: 1
        border.color: root.foreground
        Text {
          id: exportBtnLabel
          anchors.centerIn: parent
          textFormat: Text.PlainText
          text: csvExporter.running ? "Exporting…" : "Export"
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.bodySmall
        }
        MouseArea {
          id: exportArea
          anchors.fill: parent
          hoverEnabled: true
          cursorShape: Qt.PointingHandCursor
          enabled: !csvExporter.running
          onClicked: root.runCsvExport()
        }
      }
    }
    Text {
      visible: root.csvExportStatus !== ""
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: root.csvExportStatus
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
  }

  Text {
    visible: root.pluginVersion !== ""
    width: parent.width
    textFormat: Text.PlainText
    text: "Cook Meter v" + root.pluginVersion
    color: root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
  }

  component SettingSwitch: Item {
    id: sw
    property string label: ""
    property string subtitle: ""
    property bool checked: false
    property color foreground: root.foreground
    property color dimColor: root.dim
    property color trackColor: root.track
    property color onColor: root.green
    property string fontFamily: root.fontFamily
    signal toggled()
    height: Math.max(swText.height, Style.space(20)) + Style.space(6)
    opacity: enabled ? 1 : 0.4
    Item {
      id: swText
      anchors.verticalCenter: parent.verticalCenter
      width: parent.width - Style.space(52)
      height: swLabel.implicitHeight + (swSub.visible ? swSub.implicitHeight + Style.space(2) : 0)
      Text {
        id: swLabel
        anchors.top: parent.top
        width: parent.width
        textFormat: Text.PlainText
        text: sw.label
        color: sw.foreground
        font.family: sw.fontFamily
        font.pixelSize: Style.font.body
        wrapMode: Text.WordWrap
      }
      Text {
        id: swSub
        anchors.top: swLabel.bottom
        anchors.topMargin: Style.space(2)
        width: parent.width
        visible: sw.subtitle !== ""
        textFormat: Text.PlainText
        text: sw.subtitle
        color: sw.dimColor
        font.family: sw.fontFamily
        font.pixelSize: Style.font.caption
        wrapMode: Text.WordWrap
      }
    }
    Rectangle {
      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      width: Style.space(38)
      height: Style.space(20)
      radius: height / 2
      color: sw.checked ? sw.onColor : sw.trackColor
      border.width: 1
      border.color: Qt.rgba(sw.foreground.r, sw.foreground.g, sw.foreground.b, 0.4)
      Rectangle {
        width: parent.height - Style.space(6)
        height: width
        radius: width / 2
        anchors.verticalCenter: parent.verticalCenter
        x: sw.checked ? parent.width - width - Style.space(3) : Style.space(3)
        color: sw.foreground
      }
    }
    MouseArea {
      anchors.fill: parent
      enabled: sw.enabled
      cursorShape: Qt.PointingHandCursor
      onClicked: sw.toggled()
    }
  }

  // Sound volume: - / + in steps of 10, the level, and a play button to hear it.
  component VolumeRow: Item {
    id: vr
    property int volume: 60
    property color foreground: root.foreground
    property color trackColor: root.track
    property string fontFamily: root.fontFamily
    signal step(int delta)
    signal play()
    height: Style.space(30)
    opacity: enabled ? 1 : 0.4
    Text {
      anchors.verticalCenter: parent.verticalCenter
      textFormat: Text.PlainText
      text: "Sound volume"
      color: vr.foreground
      font.family: vr.fontFamily
      font.pixelSize: Style.font.body
    }
    Row {
      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.space(6)
      Repeater {
        model: [{ glyph: "\u2212", delta: -10 }, { glyph: "+", delta: 10 }]
        Rectangle {
          required property var modelData
          width: Style.space(26); height: Style.space(24); radius: Style.cornerRadius
          color: vr.trackColor
          Text { anchors.centerIn: parent; textFormat: Text.PlainText; text: modelData.glyph; color: vr.foreground; font.family: vr.fontFamily; font.pixelSize: Style.font.body }
          MouseArea { anchors.fill: parent; enabled: vr.enabled; cursorShape: Qt.PointingHandCursor; onClicked: vr.step(modelData.delta) }
        }
      }
      Text {
        width: Style.space(42)
        anchors.verticalCenter: parent.verticalCenter
        horizontalAlignment: Text.AlignHCenter
        textFormat: Text.PlainText
        text: vr.volume + "%"
        color: vr.foreground
        font.family: vr.fontFamily
        font.pixelSize: Style.font.body
        font.bold: true
      }
      Rectangle {
        width: Style.space(26); height: Style.space(24); radius: Style.cornerRadius
        color: vr.trackColor
        Text { anchors.centerIn: parent; textFormat: Text.PlainText; text: "\u25b6"; color: vr.foreground; font.family: vr.fontFamily; font.pixelSize: Style.font.caption }
        MouseArea { anchors.fill: parent; enabled: vr.enabled; cursorShape: Qt.PointingHandCursor; onClicked: vr.play() }
      }
    }
  }

  // A setting shown as − / value / +, like VolumeRow but for any step size.
  component SettingStepper: Item {
    id: st
    property string label: ""
    property string subtitle: ""
    property string valueText: ""
    property real stepSize: 1
    property color foreground: root.foreground
    property color dimColor: root.dim
    property color trackColor: root.track
    property string fontFamily: root.fontFamily
    signal step(real delta)
    height: Math.max(stText.height, Style.space(30)) + Style.space(6)
    opacity: enabled ? 1 : 0.4
    Item {
      id: stText
      anchors.verticalCenter: parent.verticalCenter
      width: parent.width - stControls.width - Style.space(12)
      height: stLabel.implicitHeight + (stSub.visible ? stSub.implicitHeight + Style.space(2) : 0)
      Text {
        id: stLabel
        anchors.top: parent.top
        width: parent.width
        textFormat: Text.PlainText
        text: st.label
        color: st.foreground
        font.family: st.fontFamily
        font.pixelSize: Style.font.body
        wrapMode: Text.WordWrap
      }
      Text {
        id: stSub
        anchors.top: stLabel.bottom
        anchors.topMargin: Style.space(2)
        width: parent.width
        visible: st.subtitle !== ""
        textFormat: Text.PlainText
        text: st.subtitle
        color: st.dimColor
        font.family: st.fontFamily
        font.pixelSize: Style.font.caption
        wrapMode: Text.WordWrap
      }
    }
    Row {
      id: stControls
      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.space(6)
      Rectangle {
        width: Style.space(26); height: Style.space(24); radius: Style.cornerRadius
        color: st.trackColor
        Text { anchors.centerIn: parent; textFormat: Text.PlainText; text: "\u2212"; color: st.foreground; font.family: st.fontFamily; font.pixelSize: Style.font.body }
        MouseArea { anchors.fill: parent; enabled: st.enabled; cursorShape: Qt.PointingHandCursor; onClicked: st.step(-st.stepSize) }
      }
      Text {
        width: Style.space(56)
        anchors.verticalCenter: parent.verticalCenter
        horizontalAlignment: Text.AlignHCenter
        textFormat: Text.PlainText
        text: st.valueText
        color: st.foreground
        font.family: st.fontFamily
        font.pixelSize: Style.font.body
        font.bold: true
      }
      Rectangle {
        width: Style.space(26); height: Style.space(24); radius: Style.cornerRadius
        color: st.trackColor
        Text { anchors.centerIn: parent; textFormat: Text.PlainText; text: "+"; color: st.foreground; font.family: st.fontFamily; font.pixelSize: Style.font.body }
        MouseArea { anchors.fill: parent; enabled: st.enabled; cursorShape: Qt.PointingHandCursor; onClicked: st.step(st.stepSize) }
      }
    }
  }

  // A label/subtitle with a wrapping row of MiniChips; "" effort means Auto (unset).
  component EffortPicker: Item {
    id: ep
    property var panelRoot
    property string label: ""
    property string subtitle: ""
    property string effort: ""
    property color foreground: root.foreground
    property color dimColor: root.dim
    property string fontFamily: root.fontFamily
    signal picked(string value)
    height: epCol.implicitHeight + Style.space(6)
    Column {
      id: epCol
      width: parent.width
      spacing: Style.space(4)
      Text {
        width: parent.width
        textFormat: Text.PlainText
        text: ep.label
        color: ep.foreground
        font.family: ep.fontFamily
        font.pixelSize: Style.font.bodySmall
        font.bold: true
        wrapMode: Text.WordWrap
      }
      Text {
        width: parent.width
        visible: ep.subtitle !== ""
        textFormat: Text.PlainText
        text: ep.subtitle
        color: ep.dimColor
        font.family: ep.fontFamily
        font.pixelSize: Style.font.caption
        wrapMode: Text.WordWrap
      }
      Flow {
        width: parent.width
        spacing: Style.space(6)
        Repeater {
          model: ["", "low", "medium", "high", "xhigh", "max"]
          MiniChip {
            required property var modelData
            root: ep.panelRoot
            label: modelData === "" ? "Auto" : modelData.charAt(0).toUpperCase() + modelData.slice(1)
            tip: modelData === "" ? "The agent's own default effort" : "Run at " + modelData + " effort"
            on: ep.effort === modelData
            onClicked: ep.picked(modelData)
          }
        }
      }
    }
  }
}
