import QtQuick
import QtQuick.Controls
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Ui
import "panel/widgets"
import "panel/constance"
import "constance-last-goal.js" as LastGoal
import "usage-colors.js" as UsageColors

// Constance view, first half (split from Panel.qml's constanceView): the tiles Row,
// the instance box, the Brain/Milk/goal box, and the run/report tiles. `root` is the
// Panel; keyCatcher and the constance* Processes stay in Panel.qml and are passed in.
// goalArea, constanceInstanceSwitcher and milkArea are aliased so Panel.qml can still
// reach them (goal box focus, Left/Right instance cycling, the milk-step readout).
Column {
  id: constancePanel
  visible: root.constanceOpen
  width: parent.width
  spacing: Style.space(14)

  property var root
  // Children take these under other names: `root: root` on a child names the child's own property.
  readonly property var panelRoot: root
  readonly property var panelBrowser: folderBrowser
  readonly property var panelNameAsker: nameAsker
  property var keyCatcher
  property var constanceStarter
  property var constanceGoalsRunner
  property var constanceStopper
  required property var folderBrowser
  required property var nameAsker
  property alias goalArea: goalArea
  property alias constanceInstanceSwitcher: constanceInstanceSwitcher
  property alias milkArea: milkArea

  // A goal whose folder is the live plugin folder can never start:
  // constance.mjs resolveDir refuses it. bin/constance-pluginwarn.mjs scans
  // every Constance instance's saved and queued goals; the Process below feeds
  // the calm warning line; the
  // folder picker itself never offers the plugin folder (PanelPickersLogic's
  // isPluginFolder), and if one is picked anyway the Start button hides behind
  // the same warning.
  property var pluginDirGoalRows: []
  // The release check's last answer (bin/constance.mjs release-check --json,
  // run by PanelConstanceState's constanceReleaseRunner at most once a minute
  // while her screen is open): { ahead, behind, workVersion, liveVersion,
  // dirty, blocked, diverged, command, line }. null until a good read; the
  // line below stays hidden on null, on ahead === 0 and on any failure. The
  // panel never installs — it only shows the command that would.
  property var constanceRelease: null
  readonly property string constanceReleaseLine: {
    var r = constanceRelease
    if (!r || !(Number(r.ahead) > 0)) return ""
    return r.line === undefined || r.line === null ? "" : String(r.line).trim()
  }
  readonly property string constanceReleaseCommand: {
    var r = constanceRelease
    return r && r.command !== undefined && r.command !== null ? String(r.command) : ""
  }
  // The same rule as PanelPickersLogic.qml's isPluginFolder / bin/scratch-root.mjs
  // insidePluginsDir: the plugin dir itself or anything under a plugins dir.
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
    var xdg = Quickshell.env("XDG_CONFIG_HOME") || ""
    if (xdg !== "") roots.push(String(xdg).replace(/\/+$/, "") + "/omarchy/plugins")
    for (var i = 0; i < roots.length; i++) {
      var r = roots[i]
      if (norm === r || norm.indexOf(r + "/") === 0) return true
    }
    return false
  }
  function pickedFolderIsPlugin() {
    if (root.squadNewName !== "") return false
    return isPluginFolder(root.squadRepo !== "" ? root.squadRepo : root.home)
  }
  function pluginWarnText(row) {
    var what = row && row.kind === "queue" ? "Queued goal" : "Goal"
    var inst = row && row.instance ? String(row.instance) : ""
    return what + " in Constance " + inst + " points at the plugin folder; it won't start. Pick a project folder."
  }
  readonly property string pluginDirGoalWarning: {
    if (pluginDirGoalRows.length > 0) {
      var t = pluginWarnText(pluginDirGoalRows[0])
      if (pluginDirGoalRows.length > 1) t += " (+" + (pluginDirGoalRows.length - 1) + " more)"
      return t
    }
    return pickedFolderIsPlugin() ? "That folder is the live plugin; it won't start. Pick a project folder." : ""
  }
  Process {
    id: pluginWarnRunner
    command: ["node", root.pluginDir + "/bin/constance-pluginwarn.mjs", "--json"]
    stdout: StdioCollector {
      onStreamFinished: {
        try {
          var rows = JSON.parse(String(text || ""))
          constancePanel.pluginDirGoalRows = Array.isArray(rows) ? rows : []
        } catch (e) { constancePanel.pluginDirGoalRows = [] }
      }
    }
  }
  // Re-scan while her screen is open so a goal added or removed elsewhere
  // doesn't leave a stale warning.
  Timer {
    interval: 15000
    repeat: true
    running: root.constanceOpen
    triggeredOnStart: true
    onTriggered: if (!pluginWarnRunner.running) pluginWarnRunner.running = true
  }

  Row {
    id: constanceHead
    visible: root.constanceActive
    width: parent.width
    spacing: Style.space(8)
    readonly property real tileW: (width - spacing * 3) / 4
    // status.board.tiles (bin/constance-tiles.mjs) carries the same four tiles
    // with their own label/value/hint; when it isn't a 4-array the tiles fall
    // back to the values read straight off the payload, as before. Colours
    // stay the panel's own rules either way.
    readonly property var tileModels: {
      var bt = root.constance && root.constance.board ? root.constance.board.tiles : null
      var useBoard = bt && bt.length === 4
      var m = [
        { label: "done", text: root.constanceChecklistTotal > 0 ? root.constanceChecklistDone + "/" + root.constanceChecklistTotal : "—",
          color: root.constanceChecklistTotal > 0 && root.constanceChecklistDone === root.constanceChecklistTotal ? root.green : root.foreground,
          hint: "Jobs finished and reviewed this goal." },
        { label: "running", text: String(root.constanceRunningCount), color: root.foreground,
          hint: "Worker jobs running right now, out of the slots free." },
        { label: "session", text: root.constanceSessionUsed >= 0 ? Math.round(root.constanceSessionUsed * 100) + "%" : "—",
          color: root.constanceSessionUsed >= 0 ? root.meterColor(root.constanceSessionUsed) : root.dim,
          hint: "How much of the Lead Chef's session window is used." },
        { label: "per 1%", text: root.constancePerPctText, color: root.constancePerPctColor,
          hint: "Worker tokens produced for each 1% of the Lead Chef's session." }
      ]
      if (!useBoard) return m
      var out = []
      for (var i = 0; i < 4; i++) {
        var t = bt[i] || {}
        out.push({
          label: t.label !== undefined && t.label !== null && t.label !== "" ? String(t.label) : m[i].label,
          text: t.value !== undefined && t.value !== null && t.value !== "" ? String(t.value) : m[i].text,
          color: constanceHead.tileColor(i, t, m[i]),
          hint: t.hint !== undefined && t.hint !== null ? String(t.hint) : ""
        })
      }
      return out
    }
    // A tile the board swapped (the binding limit in place of "session",
    // accepted/hour in place of "per 1%") is coloured from its own value, not
    // from the session/per-1% numbers it replaced; "unknown" stays dim.
    function tileColor(i, t, fallback) {
      if (i === 2 && t.id !== "session") {
        var pct = /^(\d+)%$/.exec(String(t.value || ""))
        return pct ? root.meterColor(Number(pct[1]) / 100) : root.dim
      }
      if (i === 3 && t.id !== "per 1%") return String(t.value || "") === "unknown" ? root.dim : root.foreground
      return fallback.color
    }
    Repeater {
      model: constanceHead.tileModels
      delegate: Rectangle {
        required property var modelData
        width: constanceHead.tileW
        height: tileNum.implicitHeight + tileLabel.implicitHeight + Style.space(12)
        radius: Style.cornerRadius
        color: root.soft(root.foreground, 0.04)
        border.width: 1
        border.color: root.soft(root.foreground, 0.12)
        Text {
          id: tileNum
          anchors.left: parent.left
          anchors.right: parent.right
          anchors.top: parent.top
          anchors.margins: Style.space(7)
          horizontalAlignment: Text.AlignLeft
          textFormat: Text.PlainText
          elide: Text.ElideRight
          text: modelData.text
          color: modelData.color
          font.family: root.fontFamily
          font.pixelSize: Style.font.body * 1.8
          font.bold: true
        }
        Text {
          id: tileLabel
          anchors.left: tileNum.left
          anchors.right: tileNum.right
          anchors.top: tileNum.bottom
          anchors.topMargin: Style.space(2)
          textFormat: Text.PlainText
          text: modelData.label
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
        MouseArea {
          id: tileArea
          anchors.fill: parent
          hoverEnabled: true
        }
        PanelToolTip { visible: tileArea.containsMouse && modelData.hint !== ""; text: modelData.hint; fontFamily: root.fontFamily }
      }
    }
  }

  // The instance switcher and the all-instances overview sit above the goal box:
  // ‹ Constance A › picks whose goal, jobs and log the panel shows (Left/Right do the
  // same while the goal TextArea doesn't have the keys); the overview is one line per
  // instance plus the shared Devin pool, straight from status's `overview`. The
  // switcher only appears when more than one instance has a state dir.
  Column {
    id: constanceInstanceBox
    width: parent.width
    spacing: Style.space(4)
    // The switcher doubles as her screen title ("‹ Constance A · folder ›"):
    // "Constance" is lettered along the usage gradient, like the header titles.
    Item {
      id: constanceTitle
      width: parent.width
      height: constanceInstanceSwitcher.implicitHeight
      InstanceSwitcher {
        id: constanceInstanceSwitcher
        width: parent.width
        height: implicitHeight
        canAdd: root.constanceNextAddId() !== ""
        addLabel: "+ " + root.constanceNextAddId()
        onAddClicked: root.constanceAddInstance()
        ids: root.constanceSwitchIds()
        index: root.constanceSwitchIndex()
        folder: root.constanceSwitchFolder()
        foreground: root.foreground
        dim: root.dim
        fontFamily: root.fontFamily
        meterColor: function(p) { return root.meterColor(p) }
        onMoved: function(i) {
          root.constanceSwitchMoved(i)
          // step()'s write to index removed the binding above; restore it.
          index = Qt.binding(function() { return root.constanceSwitchIndex() })
        }
      }
    }
    InstanceOverview {
      width: parent.width
      overview: root.constance.overview || null
      foreground: root.foreground
      dim: root.dim
      fontFamily: root.fontFamily
    }
  }

  // Top to bottom: the goal box, what she is doing (errors, last or current goal,
  // report, now, progress), then her tuning. The meters follow in their own column.
  Column {
    id: constanceSetup
    width: parent.width
    spacing: Style.space(14)
    // Goal box and input controls
    Column {
      id: constanceGoalBox
      visible: !root.constanceActive || root.constanceAddingGoal || root.constanceEditId !== ""
      width: parent.width
      spacing: Style.space(10)
      PanelSectionHeader { width: parent.width; text: root.constanceEditId !== "" ? "EDIT GOAL" : (root.constanceActive ? "ADD A GOAL" : "GOAL") }
      Rectangle {
        id: goalBox
        width: parent.width
        readonly property real vPad: Style.space(9)
        readonly property real lineH: goalArea.contentHeight / Math.max(1, goalArea.lineCount)
        height: Math.max(lineH * 3, Math.min(lineH * 12, goalArea.contentHeight)) + vPad * 2
        radius: Style.cornerRadius
        color: Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, goalArea.activeFocus ? 0.07 : 0.045)
        border.width: 1
        border.color: goalArea.activeFocus ? Color.accent : root.soft(root.foreground, 0.3)
        clip: true
        Flickable {
          id: goalFlick
          anchors.fill: parent
          anchors.margins: goalBox.vPad
          clip: true
          contentWidth: width
          boundsBehavior: Flickable.StopAtBounds
          ScrollBar.vertical: ScrollBar { policy: goalFlick.contentHeight > goalFlick.height + 1 ? ScrollBar.AlwaysOn : ScrollBar.AlwaysOff }
          TextArea.flickable: TextArea {
            id: goalArea
            padding: 0
            rightPadding: goalFlick.contentHeight > goalFlick.height + 1 ? Style.space(10) : 0
            background: null
            wrapMode: TextEdit.Wrap
            color: root.foreground
            font.family: root.fontFamily
            font.pixelSize: Style.font.bodySmall
            placeholderText: "Tell her once, in plain words: e.g. add a dark mode switch"
            placeholderTextColor: root.dim
            activeFocusOnPress: true
            onActiveFocusChanged: root.constanceTyping = activeFocus
            Keys.onPressed: function(event) { if (event.key === Qt.Key_V && (event.modifiers & Qt.ControlModifier)) { event.accepted = true; goalArea.paste() } }
            Keys.onEscapePressed: { goalArea.focus = false; keyCatcher.forceActiveFocus() }
            Keys.onReturnPressed: function(event) { if (event.modifiers & Qt.ControlModifier) { event.accepted = true; root.submitConstanceGoal() } }
          }
        }
        TapHandler { acceptedButtons: Qt.LeftButton | Qt.RightButton | Qt.MiddleButton; onPressedChanged: if (pressed) goalArea.forceActiveFocus() }
      }
      FolderPicker { width: parent.width; plainOthers: true; root: panelRoot; folderBrowser: panelBrowser; nameAsker: panelNameAsker }
      // Before a goal starts: no worker available means the Lead Chef does it all (board.noWorkers).
      Text {
        visible: text !== ""
        width: parent.width
        textFormat: Text.PlainText
        wrapMode: Text.WordWrap
        text: !root.constanceActive ? (root.constanceBoard.noWorkers || "") : ""
        color: root.amber
        font.family: root.fontFamily
        font.pixelSize: Style.font.bodySmall
      }
      Row {
        width: parent.width
        spacing: Style.space(10)
        Rectangle {
          id: goTile
          visible: !constancePanel.pickedFolderIsPlugin()
          readonly property bool ready: goalArea.text.trim() !== "" && !constanceStarter.running && !constanceGoalsRunner.running
          width: parent.width - practiceToggle.width - parent.spacing
          height: goLabel.implicitHeight + Style.space(20)
          radius: Style.cornerRadius
          opacity: ready ? 1 : 0.4
          color: goArea.containsMouse && ready ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.3) : Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.18)
          border.width: 1
          border.color: root.soft(Color.accent, ready ? 0.9 : 0.4)
          Text {
            id: goLabel
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: constanceStarter.running ? "Starting..." : (root.constanceEditId !== "" ? "Save changes" : (root.constanceActive ? "Add to queue" : "Start"))
            color: Color.accent
            font.family: root.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }
          MouseArea { id: goArea; anchors.fill: parent; enabled: goTile.ready; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: root.submitConstanceGoal() }
          PanelToolTip { visible: goArea.containsMouse; text: root.constanceActive || root.constanceEditId !== "" ? "Queued goals start by themselves, in order, when the one before ends well. Ctrl+Enter works too." : "She plans it, hands pieces to free agents under their limits, reviews everything and reports here. Ctrl+Enter works too."; fontFamily: root.fontFamily }
        }
        Item {
          id: practiceToggle
          width: pracText.implicitWidth + Style.space(10) + Style.space(38)
          height: Math.max(goTile.height, Style.space(24))
          Text {
            id: pracText
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: "Practice"
            color: root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
          Rectangle {
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            width: Style.space(38)
            height: Style.space(20)
            radius: height / 2
            color: root.constancePractice ? root.green : root.track
            border.width: 1
            border.color: Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.4)
            Rectangle {
              width: parent.height - Style.space(6)
              height: width
              radius: width / 2
              anchors.verticalCenter: parent.verticalCenter
              x: root.constancePractice ? parent.width - width - Style.space(3) : Style.space(3)
              color: root.foreground
            }
          }
          MouseArea {
            id: pracArea
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: root.writeSetting(["constancePractice", String(!root.constancePractice)])
          }
          PanelToolTip { visible: pracArea.containsMouse; text: "Dry run: she plans and writes every handoff prompt to the log, but launches nothing and changes no files. Off by default."; fontFamily: root.fontFamily }
        }
      }
      Text {
        visible: root.constanceAddingGoal || root.constanceEditId !== ""
        textFormat: Text.PlainText
        text: "Cancel"
        color: Color.accent
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
        MouseArea { anchors.fill: parent; cursorShape: Qt.PointingHandCursor; onClicked: root.cancelGoalEdit() }
      }
    }

    Text {
      visible: root.constanceError !== ""
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: root.constanceError
      color: root.red
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
    Text {
      visible: String(root.constanceReadError || '') !== ''
      width: parent.width
      textFormat: Text.PlainText
      elide: Text.ElideRight
      maximumLineCount: 1
      text: root.constanceReadError
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
    Text {
      visible: constancePanel.pluginDirGoalWarning !== ""
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: constancePanel.pluginDirGoalWarning
      color: root.amber
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }

    // One calm line when a newer plugin is ready ("1.66.0 ready to install");
    // the command that installs it rides the tooltip. Hidden entirely when
    // the check fails, prints nothing, or reports nothing ahead.
    Item {
      visible: constancePanel.constanceReleaseLine !== ""
      width: parent.width
      height: releaseLine.implicitHeight
      Text {
        id: releaseLine
        anchors.left: parent.left
        anchors.right: parent.right
        textFormat: Text.PlainText
        elide: Text.ElideRight
        maximumLineCount: 1
        text: constancePanel.constanceReleaseLine
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
      }
      MouseArea { id: releaseLineArea; anchors.fill: parent; hoverEnabled: true }
      PanelToolTip { visible: releaseLineArea.containsMouse && constancePanel.constanceReleaseCommand !== ""; text: constancePanel.constanceReleaseCommand; fontFamily: root.fontFamily }
    }

    // Last goal: a finished goal folded into one line (dot, status · checklist · when,
    // its first line). Show report unfolds everything below, report included.
    Item {
      id: lastGoalRow
      visible: root.constanceFinished
      width: parent.width
      height: Math.max(lastGoalText.implicitHeight, lastGoalChip.height)
      readonly property string tone: LastGoal.tone(root.constance.goal)
      readonly property color dot: tone === "green" ? root.green : tone === "red" ? root.red : root.amber
      Rectangle {
        id: lastGoalDot
        anchors.left: parent.left
        anchors.verticalCenter: parent.verticalCenter
        width: Style.space(8); height: width; radius: width / 2
        color: lastGoalRow.dot
      }
      Text {
        id: lastGoalText
        anchors.left: lastGoalDot.right
        anchors.leftMargin: Style.space(8)
        anchors.right: lastGoalChip.left
        anchors.rightMargin: Style.space(10)
        anchors.verticalCenter: parent.verticalCenter
        textFormat: Text.PlainText
        elide: Text.ElideRight
        maximumLineCount: 1
        text: "Last goal · " + LastGoal.summary(root.constance.goal, root.constanceChecklistDone, root.constanceChecklistTotal, root.constanceNow) + " — " + LastGoal.title(root.constance.goal)
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.bodySmall
      }
      MiniChip {
        id: lastGoalChip
        root: panelRoot
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        label: root.constanceLastOpen ? "Hide" : "Show report"
        tip: root.constanceLastOpen ? "Fold the last goal back into one line" : "The full goal, her report, the checklist and the jobs"
        onClicked: root.toggleLastGoal()
      }
    }

    // The current (or last) goal: what she is on, her pace, and run controls (Keep going, Stop).
    Column {
      id: constanceRunControls
      visible: !!root.constance.goal && (!root.constanceFinished || root.constanceLastOpen)
      width: parent.width
      spacing: Style.space(6)
      Item {
        width: parent.width
        height: Math.max(goalLine.implicitHeight, Math.max(keepTile.visible ? keepTile.height : 0, stopTile.visible ? stopTile.height : 0))
        Text {
          id: goalLine
          anchors.left: parent.left
          anchors.right: actRow.left
          anchors.rightMargin: Style.space(10)
          anchors.verticalCenter: parent.verticalCenter
          textFormat: Text.PlainText
          wrapMode: Text.WordWrap
          maximumLineCount: 3
          elide: Text.ElideRight
          text: root.constanceGoalLine()
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.bodySmall
          font.bold: true
        }
        Row {
          id: actRow
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(8)
          Rectangle {
            id: keepTile
            visible: !!root.constance.goal && root.constance.goal.status === "paused" && !!root.constance.pace && root.constance.pace.mode === "stop" && !!root.constance.pace.title && !root.constance.pace.hard
            width: keepLabel.implicitWidth + Style.space(24)
            height: keepLabel.implicitHeight + Style.space(14)
            radius: Style.cornerRadius
            color: root.soft(root.green, keepArea.containsMouse ? 0.3 : 0.15)
            border.width: 1
            border.color: root.soft(root.green, 0.5)
            Text {
              id: keepLabel
              anchors.centerIn: parent
              textFormat: Text.PlainText
              text: "Keep going"
              color: root.green
              font.family: root.fontFamily
              font.pixelSize: Style.font.bodySmall
              font.bold: true
            }
            MouseArea { id: keepArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: root.keepConstanceGoing() }
            PanelToolTip { visible: keepArea.containsMouse; text: "Resume her now even though a limit paused her; she keeps delegating and only stops at the last few percent before the reset, until that window resets"; fontFamily: root.fontFamily }
          }
          Rectangle {
            id: stopTile
            visible: root.constanceActive
            width: stopLabel.implicitWidth + Style.space(24)
            height: stopLabel.implicitHeight + Style.space(14)
            radius: Style.cornerRadius
            color: root.soft(root.red, stopArea.containsMouse ? 0.3 : 0.15)
            border.width: 1
            border.color: root.soft(root.red, 0.5)
            Text {
              id: stopLabel
              anchors.centerIn: parent
              textFormat: Text.PlainText
              text: constanceStopper.running ? "Stopping..." : "Stop"
              color: root.red
              font.family: root.fontFamily
              font.pixelSize: Style.font.bodySmall
              font.bold: true
            }
            MouseArea { id: stopArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: root.stopConstance() }
            PanelToolTip { visible: stopArea.containsMouse; text: "Halts Constance and every job she handed out, at once"; fontFamily: root.fontFamily }
          }
        }
      }
      Text {
        visible: text !== ""
        width: parent.width
        textFormat: Text.PlainText
        wrapMode: Text.WordWrap
        text: root.constance.goal ? (root.constance.goal.status === "paused" ? String(root.constance.goal.pauseReason || "")
          : (root.constanceActive && root.constance.pace ? "Her pace: " + root.constance.pace.reason : "")) + "  " + root.shortPath(root.constance.goal.dir) : ""
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
      }
    }

    // The finished goal's full report (her own words), selectable, with Copy.
    Item {
      visible: root.constanceFinished && root.constanceLastOpen && lastReport.text !== ""
      width: parent.width
      height: visible ? lastReport.contentHeight + Style.space(4) : 0
      TextEdit {
        id: lastReport
        anchors.left: parent.left
        anchors.right: lastReportCopy.left
        anchors.rightMargin: Style.space(8)
        anchors.top: parent.top
        readOnly: true
        selectByMouse: true
        textFormat: TextEdit.PlainText
        wrapMode: TextEdit.Wrap
        text: root.constance.goal && root.constanceLastReportId === String(root.constance.goal.id) && root.constanceLastReport !== "" ? root.constanceLastReport : LastGoal.report(root.constance.goal)
        color: root.foreground
        selectionColor: root.soft(Color.accent, 0.35)
        selectedTextColor: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
        onActiveFocusChanged: root.constanceTyping = activeFocus
        Keys.onEscapePressed: { lastReport.deselect(); lastReport.focus = false; keyCatcher.forceActiveFocus() }
      }
      CopyChip {
        id: lastReportCopy
        root: panelRoot
        anchors.right: parent.right
        anchors.top: parent.top
        tip: "Copy her report"
        onCopy: root.copyText(lastReport.text)
      }
    }

    // Now: one plain sentence of what is happening ("Devin 2 is on fixing the guard; 2 jobs waiting for review.").
    Text {
      visible: text !== ""
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: root.constanceFinished && !root.constanceLastOpen && !(root.constance.goal && root.constance.goal.needsOwner) ? "" : (root.constanceBoard.now || "")
      color: root.constance.goal && root.constance.goal.needsOwner && !root.constanceActive ? root.amber : root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.bodySmall
    }

    // Her progress ping (status.progress.line): one calm secondary line
    // under Now; the row is hidden when the payload carries none.
    Text {
      visible: text !== ""
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: root.constanceFinished && !root.constanceLastOpen ? "" : ((root.constance.progress && root.constance.progress.line) ? String(root.constance.progress.line) : "")
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }

    // Tuning section: Host banner, Brain, Lead Chef model, Milk slider
    Column {
      id: constanceTune
      width: parent.width
      spacing: Style.space(14)
      PanelSectionHeader { width: parent.width; text: "TUNING" }
      // Host level: a red banner while any worker runs outside the sandbox
      // (bin/constance-levels.mjs); a failed read of the levels is one calm dim line.
      PanelHostBanner {
        width: parent.width
        root: panelRoot
        levels: panelRoot.constance && Array.isArray(panelRoot.constance.hostLevels) ? panelRoot.constance.hostLevels : []
      }
      Text {
        readonly property string err: panelRoot.constance && panelRoot.constance.hostLevelsError ? String(panelRoot.constance.hostLevelsError) : ""
        visible: err !== ""
        width: parent.width
        textFormat: Text.PlainText
        elide: Text.ElideRight
        maximumLineCount: 1
        text: "Host levels unreadable: " + err
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
      }

      // Brain: which agent's model she thinks with. The pick saves constanceBrain;
      // the caption under the chips says why the wanted brain isn't running, or what
      // it runs on. Sandbox and guardrails stay either way.
      Column {
        width: parent.width
        spacing: Style.space(4)
        Flow {
          width: parent.width
          spacing: Style.space(6)
          Text {
            textFormat: Text.PlainText
            text: "Brain"
            color: root.foreground
            font.family: root.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: true
            height: Style.font.bodySmall * 1.3
            verticalAlignment: Text.AlignVCenter
          }
          MiniChip {
            root: panelRoot
            label: "Claude Code"
            tip: "She thinks with Claude Code (the claude CLI login)"
            on: root.constanceBrain === "claude"
            onClicked: root.writeSetting(["constanceBrain", "claude"])
          }
          MiniChip {
            root: panelRoot
            label: "Antigravity"
            tip: "She thinks with Antigravity (the agy CLI login)"
            on: root.constanceBrain === "antigravity"
            onClicked: root.writeSetting(["constanceBrain", "antigravity"])
          }
          MiniChip {
            root: panelRoot
            label: "Grok"
            tip: "She thinks with Grok (the grok CLI login)"
            on: root.constanceBrain === "grok"
            onClicked: root.writeSetting(["constanceBrain", "grok"])
          }
          MiniChip {
            root: panelRoot
            label: "Codex"
            tip: "She thinks with Codex (the codex CLI login)"
            on: root.constanceBrain === "codex"
            onClicked: root.writeSetting(["constanceBrain", "codex"])
          }
          MiniChip {
            root: panelRoot
            label: "Copilot"
            tip: "She thinks with Copilot (the copilot CLI login)"
            on: root.constanceBrain === "copilot"
            onClicked: root.writeSetting(["constanceBrain", "copilot"])
          }
          MiniChip {
            root: panelRoot
            label: "Use it or lose it"
            tip: "When a reset is close and an agent has room it won't use in time, she spends it on worthwhile work from the project's backlog (.constance/backlog.md), never just to burn it. Off: leftover room is left alone."
            on: root.constanceSpareOn
            onClicked: root.writeSetting(["constanceUseItOrLoseIt", String(!root.constanceSpareOn)])
          }
        }
        Text {
          visible: root.constanceBrainCaption !== "" && (!root.constanceBrainInfo || root.constanceBrainInfo.ok === false || root.constanceLeadCaption === "")
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.WordWrap
          text: root.constanceBrainCaption
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
        // Lead Chef: which of the brain's live models she runs on (Auto or a pick),
        // and the one-time "Keep it" confirm for a brain she chose on her own.
        PanelLeadChefPicker {
          width: parent.width
          height: implicitHeight
          root: panelRoot
        }
      }

      // Milk Opus: how much of the work she keeps for herself on the paid plan versus
      // hands to the free agents. Moving it saves constanceMilk; sandbox and guardrails
      // stay on at every setting.
      Column {
        width: parent.width
        spacing: Style.space(4)
        Item {
          width: parent.width
          height: Math.max(milkTitle.implicitHeight, milkValue.implicitHeight)
          Text {
            id: milkTitle
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: root.constanceMilkLabel
            color: root.foreground
            font.family: root.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }
          Text {
            id: milkValue
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: String(root.constanceMilk)
            color: root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.caption
          }
        }
        // Who leads and on which exact model (status.brain); hidden when either is missing.
        Text {
          visible: root.constanceLeadCaption !== ""
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.WordWrap
          text: root.constanceLeadCaption
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
        Item {
          id: milkSlide
          width: parent.width
          height: Style.space(16)
          readonly property real handleW: Style.space(14)
          readonly property real pad: handleW / 2 + Style.space(2)
          Rectangle {
            id: milkRail
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.leftMargin: milkSlide.pad
            anchors.rightMargin: milkSlide.pad
            anchors.verticalCenter: parent.verticalCenter
            height: Style.space(6)
            radius: height / 2
            color: root.track
            gradient: Gradient {
              orientation: Gradient.Horizontal
              GradientStop { position: 0.0; color: UsageColors.gradient(1 - 0.0, root.panelUsage) }
              GradientStop { position: 0.2; color: UsageColors.gradient(1 - 0.2, root.panelUsage) }
              GradientStop { position: 0.4; color: UsageColors.gradient(1 - 0.4, root.panelUsage) }
              GradientStop { position: 0.6; color: UsageColors.gradient(1 - 0.6, root.panelUsage) }
              GradientStop { position: 0.8; color: UsageColors.gradient(1 - 0.8, root.panelUsage) }
              GradientStop { position: 1.0; color: UsageColors.gradient(1 - 1.0, root.panelUsage) }
            }
          }
          Rectangle {
            id: milkHandle
            width: milkSlide.handleW
            height: width
            radius: width / 2
            anchors.verticalCenter: milkRail.verticalCenter
            x: milkRail.x + milkRail.width * (milkArea.pending >= 0 ? milkArea.pending : root.constanceMilk) / 100 - width / 2
            color: root.foreground
            border.width: 1
            border.color: root.soft(root.foreground, 0.4)
          }
          MouseArea {
            id: milkArea
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            preventStealing: true
            property int pending: -1
            function setFromX(x) {
              var f = Math.max(0, Math.min(1, (x - milkRail.x) / milkRail.width))
              pending = Math.round(f * 4) * 25
            }
            onPressed: function(m) { setFromX(m.x) }
            onPositionChanged: function(m) { if (pressed) setFromX(m.x) }
            onReleased: {
              if (pending >= 0 && pending !== root.constanceMilk) root.writeSetting(["constanceMilk", String(pending)])
              pending = -1
            }
            onCanceled: pending = -1
          }
          PanelToolTip { visible: milkArea.containsMouse; text: root.constanceMilkLabel + " " + root.constanceMilk + ": more delegation hands almost everything to the free agents, more quality has her read every diff herself. Sandbox and guardrails stay on either way."; fontFamily: root.fontFamily }
        }
        Rectangle {
          visible: isFinite(root.constanceRevShare)
          width: parent.width * (isFinite(root.constanceRevShare) ? root.constanceRevShare : 0)
          height: Style.space(2)
          radius: height / 2
          color: root.soft(root.foreground, 0.35)
        }
        Text {
          visible: isFinite(root.constanceRevShare)
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.WordWrap
          text: "lead uses " + Math.round(root.constanceRevShare * 100) + "% of this goal's tokens"
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
        Text {
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.WordWrap
          text: root.constanceMilkStepText
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
        Item {
          width: parent.width
          height: milkLess.implicitHeight
          Text {
            id: milkLess
            anchors.left: parent.left
            textFormat: Text.PlainText
            text: "more delegation"
            color: root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.caption
          }
          Text {
            anchors.right: parent.right
            textFormat: Text.PlainText
            text: "more quality"
            color: root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.caption
          }
        }
        Text {
          text: "Sandbox and guardrails always on."
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
        Text {
          visible: root.constanceWeek !== null
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.WordWrap
          text: root.constanceWeekText
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
      }
    }
  }

  // The meters: Leverage and the Rev Meter, under their own heading, which hides
  // with them when neither tile can show.
  Column {
    id: constanceReports
    width: parent.width
    spacing: Style.space(10)
    PanelSectionHeader { width: parent.width; visible: root.constanceActive || root.constanceLastOpen; text: "REPORTS" }

    // The big leverage tile: free-worker tokens per 1% of her session,
    // colored against the 10M target; "—" until the meter can measure.
    Rectangle {
      visible: root.constanceActive || root.constanceLastOpen
      width: parent.width
      height: levNum.implicitHeight + levCap.implicitHeight + Style.space(14)
      radius: Style.cornerRadius
      color: root.soft(root.foreground, 0.04)
      border.width: 1
      border.color: root.soft(root.foreground, 0.12)
      Text {
        id: levNum
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: Style.space(10)
        horizontalAlignment: Text.AlignLeft
        textFormat: Text.PlainText
        elide: Text.ElideRight
        text: root.constanceLeverageTileText
        color: root.constanceLeverageTileColor
        font.family: root.fontFamily
        font.pixelSize: Style.font.body * 1.8
        font.bold: true
      }
      Text {
        id: levCap
        anchors.left: levNum.left
        anchors.right: levNum.right
        anchors.top: levNum.bottom
        anchors.topMargin: Style.space(2)
        textFormat: Text.PlainText
        text: "Devin tokens per 1% of session · target 10M"
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
      }
    }

    // The Rev Meter (board.rev): lanes busy against the slots open to them
    // on the needle bar, her grade, and the leverage score only when it can
    // be measured. Anything null stays hidden; no rev on the payload, no tile.
    Rectangle {
      visible: root.constanceRev !== null && (root.constanceActive || root.constanceLastOpen)
      width: parent.width
      height: revNeedle.height + revCap.implicitHeight + Style.space(14)
      radius: Style.cornerRadius
      color: root.soft(root.foreground, 0.04)
      border.width: 1
      border.color: root.soft(root.foreground, 0.12)
      Item {
        id: revNeedle
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: Style.space(10)
        height: Style.space(12)
        Rectangle {
          anchors.left: parent.left
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          height: Style.space(4)
          radius: height / 2
          color: root.track
          Rectangle {
            width: parent.width * root.constanceRevNeedle
            height: parent.height
            radius: height / 2
            color: root.revGradeColor(root.constanceRev ? root.constanceRev.grade : "")
            Behavior on width { NumberAnimation { duration: 400; easing.type: Easing.OutCubic } }
          }
          Rectangle {
            x: parent.width * root.constanceRevNeedle - width / 2
            anchors.verticalCenter: parent.verticalCenter
            width: Style.space(2)
            height: Style.space(10)
            radius: width / 2
            color: root.foreground
          }
        }
      }
      Text {
        id: revCap
        anchors.left: revNeedle.left
        anchors.right: revNeedle.right
        anchors.top: revNeedle.bottom
        anchors.topMargin: Style.space(2)
        visible: text !== ""
        textFormat: Text.PlainText
        text: root.constanceRevCaption
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
      }
    }
  }
}
