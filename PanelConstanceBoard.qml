import QtQuick
import QtQuick.Controls
import qs.Commons
import qs.Ui
import "panel/constance"
import "panel/widgets"

// The board half of constanceView (checklist, queue, jobs, scorecard, history, log, agents),
// extracted verbatim. root is the panel, keyCatcher/goalArea the ids it still owns.
Column {
  property var root
  // Children take these under other names: `root: root` on a child names the child's own property.
  readonly property var panelRoot: root
  property var keyCatcher
  property var goalArea
  // The tokens-per-1% trend across finished goals (status.goalTrend — the
  // kind:"goal" records bin/constance-outcomes.mjs appends): the last ~10
  // measurable goals as "4.1M -> 6.3M", the 10M target appended. Empty until a
  // goal's leverage could be measured.
  readonly property string goalTrendText: {
    var t = root.constance && root.constance.goalTrend
    var vals = t && Array.isArray(t.perPct) ? t.perPct : []
    var parts = []
    for (var i = 0; i < vals.length; i++) {
      var n = Number(vals[i])
      if (isFinite(n)) parts.push(root.fmtTokens(n))
    }
    if (parts.length === 0) return ""
    var target = t && isFinite(Number(t.target)) ? ", target " + root.fmtTokens(Number(t.target)) : ""
    return "Tokens per 1%: " + parts.join(" -> ") + target
  }
  // judge() flags an installed, signed-in agent whose only blocker is a settings
  // switch with needsSetting {why, setting}: those stay visible under NEEDS A
  // SETTING instead of the collapsed CAN'T USE list (constanceGroups.cant minus them).
  readonly property var constanceSettingRows: {
    var out = [], cant = root.constanceGroups ? root.constanceGroups.cant : []
    for (var i = 0; i < cant.length; i++) if (cant[i] && cant[i].needsSetting) out.push(cant[i])
    return out
  }
  readonly property var constanceCantRows: {
    var out = [], cant = root.constanceGroups ? root.constanceGroups.cant : []
    for (var i = 0; i < cant.length; i++) if (!cant[i] || !cant[i].needsSetting) out.push(cant[i])
    return out
  }
  width: parent.width
  spacing: Style.space(14)

  // One row of log filters: "Job: All 16 17 18".
  component LogFilterRow: Flow {
    id: lfr
    property string title: ""
    property var values: []
    property string picked: ""
    property var labelFor: function(v) { return v }
    signal pick(string v)
    width: parent.width
    spacing: Style.space(6)
    visible: values.length > 1
    Text { textFormat: Text.PlainText; text: lfr.title; color: root.dim; font.family: root.fontFamily; font.pixelSize: Style.font.caption; height: Style.font.caption * 1.25 + Style.space(6); verticalAlignment: Text.AlignVCenter }
    MiniChip { root: panelRoot; label: "All"; on: lfr.picked === ""; onClicked: lfr.pick("") }
    Repeater {
      model: lfr.values
      MiniChip { required property var modelData; root: panelRoot; label: lfr.labelFor(modelData); on: lfr.picked === String(modelData); onClicked: lfr.pick(lfr.picked === String(modelData) ? "" : String(modelData)) }
    }
  }
  // One Constance log line, shared by the flat list and the grouped one: selectable text
  // (drag to select, Ctrl+C copies) with its own Copy chip. Long entries show their first
  // lines until "Show all"; Copy always has it all.
  component ConstanceLogEntry: Item {
    id: logEntry
    required property var modelData
    readonly property string full: root.constanceLogLine(modelData)
    readonly property int maxLines: modelData.kind === "report" ? 30 : (modelData.kind === "practice" ? 40 : 4)
    readonly property real cap: maxLines * logText.font.pixelSize * 1.4
    readonly property bool tall: logText.contentHeight > cap + 1
    property bool expanded: false
    width: parent.width
    height: Math.max(entryCopy.height, logClip.height + (tall ? moreLabel.implicitHeight + Style.space(2) : 0))
    Item {
      id: logClip
      anchors.left: parent.left
      anchors.right: entryCopy.left
      anchors.rightMargin: Style.space(8)
      height: logEntry.tall && !logEntry.expanded ? logEntry.cap : logText.contentHeight
      clip: true
      TextEdit {
        id: logText
        width: parent.width
        readOnly: true
        selectByMouse: true
        persistentSelection: false
        textFormat: TextEdit.PlainText
        wrapMode: TextEdit.Wrap
        text: logEntry.full
        color: logEntry.modelData.kind === "report" || logEntry.modelData.kind === "review" ? root.foreground : root.dim
        selectionColor: root.soft(Color.accent, 0.35)
        selectedTextColor: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
        // While it has focus the panel's own keys (tabs, close) wait; Escape hands them back.
        onActiveFocusChanged: root.constanceTyping = activeFocus
        Keys.onEscapePressed: { logText.deselect(); logText.focus = false; keyCatcher.forceActiveFocus() }
      }
    }
    Text {
      id: moreLabel
      visible: logEntry.tall
      anchors.top: logClip.bottom
      anchors.topMargin: Style.space(2)
      textFormat: Text.PlainText
      text: logEntry.expanded ? "Show less" : "Show all"
      color: Color.accent
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
      MouseArea { anchors.fill: parent; cursorShape: Qt.PointingHandCursor; onClicked: logEntry.expanded = !logEntry.expanded }
    }
    CopyChip {
      id: entryCopy
      root: panelRoot
      anchors.right: parent.right
      anchors.top: parent.top
      tip: logEntry.modelData.kind === "practice" ? "Copy this entry with its full prompt" : "Copy this entry"
      onCopy: root.copyText(logEntry.full)
    }
  }

  // One agent row on Constance's screen: dot, name, and what she can do with it right now. A waiting
  // agent's reason is followed by when its fullest limit resets; a running job shows the task.
  component ConstanceAgentRow: Item {
    id: car
    required property var modelData
    readonly property var job: modelData && modelData.job ? modelData.job : (modelData && modelData.id ? root.constanceJobOf(modelData.id) : null)
    readonly property bool me: modelData && modelData.id === "claude"
    width: parent.width
    height: Math.max(cName.implicitHeight, cWhat.implicitHeight)
    Rectangle {
      id: cDot
      anchors.left: parent.left
      anchors.verticalCenter: cName.verticalCenter
      width: Style.space(8); height: width; radius: width / 2
      color: job ? (job.status === "held" ? root.dim : Color.accent) : (me ? Color.accent : (modelData.available ? root.green : root.unsureColor))
    }
    Text {
      id: cName
      anchors.left: cDot.right
      anchors.leftMargin: Style.space(8)
      anchors.top: parent.top
      width: Style.space(130)
      textFormat: Text.PlainText
      elide: Text.ElideRight
      text: (me ? "Constance" : (modelData.worker || root.constanceAgentName(modelData.id))) + (modelData.account ? " (" + modelData.account + ")" : "")
      color: modelData.available || job || me ? root.foreground : root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.bodySmall
      font.bold: !!job || me
    }
    Text {
      id: cWhat
      anchors.left: cName.right
      anchors.leftMargin: Style.space(8)
      anchors.right: parent.right
      anchors.top: parent.top
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      maximumLineCount: 2
      elide: Text.ElideRight
      text: job ? (job.status === "held" ? "Held (" + (job.heldReason || "waiting for room") + ") · Job " + job.id + ": " + job.task : "Job " + job.id + ": " + job.task)
        : me ? root.constanceClaudeLine()
        : (modelData.available ? "free: " : "")
          + (modelData.resetsAt ? (modelData.blockTitle ? modelData.blockTitle + ": " : "") + modelData.reason + " · " + root.countdown(modelData.resetsAt)
                                : modelData.reason)
          + (typeof modelData.next === "string" && modelData.next.length > 0 && !modelData.available ? " · " + modelData.next : "")
          + (modelData.needsSetting && !modelData.needsSetting.label && !(typeof modelData.next === "string" && modelData.next.length > 0) ? " · turn it on in Settings" : "")
      color: job ? root.foreground : root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
  }

  // The goal checklist: its items, ticked once she has checked each one, with a progress bar.
  // The bar is the stage meter (board.stage): hue colors it — red preparing,
  // yellow checklist, green review/done — overall sets the width, label sits
  // in the header, and a paused or finished goal's bar does not animate.
  Column {
    visible: root.constanceBoard.checklist && root.constanceBoard.checklist.total > 0 && (!root.constanceFinished || root.constanceLastOpen)
    width: parent.width
    spacing: Style.space(6)
    Item {
      width: parent.width
      height: Math.max(checkHeader.implicitHeight, stageTag.implicitHeight)
      PanelSectionHeader { id: checkHeader; anchors.left: parent.left; text: "CHECKLIST" }
      Text {
        id: stageTag
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        visible: text !== ""
        textFormat: Text.PlainText
        text: root.constanceStage ? String(root.constanceStage.label || "") : ""
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
      }
    }
    Rectangle {
      width: parent.width
      height: Style.space(6)
      radius: height / 2
      color: root.track
      Rectangle {
        width: parent.width * (root.constanceStage && isFinite(Number(root.constanceStage.overall))
          ? Math.max(0, Math.min(1, Number(root.constanceStage.overall)))
          : (root.constanceBoard.checklist.total ? root.constanceBoard.checklist.done / root.constanceBoard.checklist.total : 0))
        height: parent.height
        radius: height / 2
        color: root.constanceStage ? root.stageColor(root.constanceStage.hue) : root.green
        Behavior on width {
          enabled: !root.constanceStage || root.constanceStage.active !== false
          NumberAnimation { duration: 400; easing.type: Easing.OutCubic }
        }
      }
    }
    Repeater {
      model: root.constanceBoard.checklist.items || []
      Item {
        required property var modelData
        readonly property bool done: modelData.state === "done"
        width: parent.width
        height: Math.max(checkBox.height, checkText.implicitHeight)
        Rectangle {
          id: checkBox
          anchors.left: parent.left
          anchors.top: parent.top
          anchors.topMargin: Style.space(1)
          width: Style.space(14); height: width
          radius: Style.space(3)
          color: parent.done ? root.green : "transparent"
          border.width: 1
          border.color: parent.done ? root.green : root.constanceStatusColor(modelData.state === "review" ? "in review" : modelData.state === "working" ? "running" : modelData.state)
          Text { anchors.centerIn: parent; visible: parent.parent.done; textFormat: Text.PlainText; text: "✓"; color: root.panelBackground; font.family: root.fontFamily; font.pixelSize: Style.font.caption; font.bold: true }
        }
        Text {
          id: checkText
          anchors.left: checkBox.right
          anchors.leftMargin: Style.space(8)
          anchors.right: parent.right
          textFormat: Text.PlainText
          wrapMode: Text.WordWrap
          maximumLineCount: 3
          elide: Text.ElideRight
          text: modelData.text + (({ working: "  · working", review: "  · in review", problem: "  · merge conflict" })[modelData.state] || "") + (modelData.by === "constance" ? "  · by Constance" : "")
          color: parent.done ? root.dim : root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
      }
    }
  }

  // The goal queue: goals waiting their turn, each with its folder. Reorder, edit, remove; she starts
  // the next one by herself when a goal ends well, and stops here when one ends needing the owner.
  Column {
    visible: root.constanceGoalQueue.goals.length > 0 || root.constanceActive || root.constanceQueueHeld
    width: parent.width
    spacing: Style.space(6)
    Item {
      width: parent.width
      height: Math.max(queueHeader.implicitHeight, queueActions.height)
      PanelSectionHeader { id: queueHeader; anchors.left: parent.left; anchors.verticalCenter: parent.verticalCenter; text: "QUEUE" + (root.constanceGoalQueue.goals.length ? " (" + root.constanceGoalQueue.goals.length + ")" : "") }
      Row {
        id: queueActions
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        spacing: Style.space(6)
        MiniChip {
          visible: !root.constanceActive && !root.constanceQueueHeld && root.constanceGoalQueue.goals.length > 0
          root: panelRoot
          label: "Start next"
          tint: root.green
          tip: "Start the first queued goal now" + (root.constanceGoalQueue.paused ? " (the queue stopped for you)" : "")
          onClicked: root.constanceGoals(["next"])
        }
        MiniChip {
          visible: (root.constanceActive || root.constanceQueueHeld) && !root.constanceAddingGoal && root.constanceEditId === ""
          root: panelRoot
          label: "+ Add a goal"
          tip: root.constanceQueueHeld ? "Line up another goal, with its own folder; it waits until you resume the queue" : "Line up another goal, with its own folder; it starts when this one ends well"
          onClicked: { root.constanceAddingGoal = true; goalArea.forceActiveFocus() }
        }
        MiniChip {
          root: panelRoot
          label: root.constanceQueueHeld ? "Resume queue" : "Pause queue"
          tint: root.constanceQueueHeld ? root.green : root.foreground
          tip: root.constanceQueueHeld ? "Let queued goals start again" + (root.constanceActive ? " when this one ends" : "; the next one starts now")
                                       : "The current goal keeps running; the next queued goal waits until you resume"
          onClicked: root.constanceGoals([root.constanceQueueHeld ? "resume" : "pause"])
        }
      }
    }
    Text {
      visible: root.constanceQueueHeld
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: "Queue paused" + (root.constanceGoalQueue.goals.length ? ": " + root.constanceGoalQueue.goals.length + (root.constanceGoalQueue.goals.length === 1 ? " goal waits" : " goals wait") + " until you resume it." : ".")
      color: root.amber
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
      font.bold: true
    }
    Text {
      visible: root.constanceGoalQueue.paused !== "" && root.constanceGoalQueue.goals.length > 0
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: "Stopped for you: " + root.constanceGoalQueue.paused
      color: root.amber
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
    Text {
      visible: root.constanceGoalQueue.goals.length === 0
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: "Nothing queued."
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
    Repeater {
      model: root.constanceGoalQueue.goals
      Item {
        id: qRow
        required property var modelData
        required property int index
        width: parent.width
        height: Math.max(qText.implicitHeight + qDir.implicitHeight + (qWait.visible ? qWait.implicitHeight + Style.space(2) : 0) + Style.space(2), qBtns.height)
        Text {
          id: qNum
          anchors.left: parent.left
          anchors.top: parent.top
          width: Style.space(18)
          textFormat: Text.PlainText
          text: (qRow.index + 1) + "."
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
        Text {
          id: qText
          anchors.left: qNum.right
          anchors.right: qBtns.left
          anchors.rightMargin: Style.space(8)
          anchors.top: parent.top
          textFormat: Text.PlainText
          wrapMode: Text.WordWrap
          maximumLineCount: 2
          elide: Text.ElideRight
          text: String(modelData.text).replace(/\s*\n\s*/g, "  ")
          color: root.constanceEditId === modelData.id ? Color.accent : root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
        Text {
          id: qDir
          anchors.left: qText.left
          anchors.right: qText.right
          anchors.top: qText.bottom
          anchors.topMargin: Style.space(2)
          textFormat: Text.PlainText
          elide: Text.ElideMiddle
          text: root.shortPath(modelData.dir)
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
        Text {
          id: qWait
          anchors.left: qText.left
          anchors.right: qText.right
          anchors.top: qDir.bottom
          anchors.topMargin: Style.space(2)
          visible: modelData.needsApproval === true
          textFormat: Text.PlainText
          elide: Text.ElideRight
          text: "waiting for your approval"
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
        Row {
          id: qBtns
          anchors.right: parent.right
          anchors.top: parent.top
          spacing: Style.space(4)
          MiniChip { visible: qRow.modelData.needsApproval === true; root: panelRoot; label: "Approve"; tip: "Let Constance start this goal"; onClicked: root.constanceGoals(["approve", qRow.modelData.id]) }
          MiniChip { root: panelRoot; label: "↑"; tip: "Move up"; opacity: qRow.index > 0 ? 1 : 0.35; onClicked: if (qRow.index > 0) root.constanceGoals(["move", qRow.modelData.id, "up"]) }
          MiniChip { root: panelRoot; label: "↓"; tip: "Move down"; opacity: qRow.index < root.constanceGoalQueue.goals.length - 1 ? 1 : 0.35; onClicked: if (qRow.index < root.constanceGoalQueue.goals.length - 1) root.constanceGoals(["move", qRow.modelData.id, "down"]) }
          MiniChip { root: panelRoot; label: "Edit"; tip: "Change its text or folder in the goal box"; on: root.constanceEditId === qRow.modelData.id; onClicked: root.editQueuedGoal(qRow.modelData) }
          MiniChip { root: panelRoot; label: "✕"; tint: root.red; tip: "Remove it from the queue"; onClicked: { if (root.constanceEditId === qRow.modelData.id) root.cancelGoalEdit(); root.constanceGoals(["rm", qRow.modelData.id]) } }
        }
      }
    }
  }

  // "Clear stuck" on the JOBS header. PanelConstanceRunners is a sibling created by Panel.qml,
  // so its id isn't reachable here; the chip finds it as the panel child that owns
  // constanceUnreserve(). First click lists what `unreserve --json` would clear, second runs
  // `unreserve --yes`.
  property var unreserveHost: null
  function constanceUnreserveHost() {
    if (unreserveHost && typeof unreserveHost.constanceUnreserve === "function") return unreserveHost
    var kids = root.children || []
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i]
      if (k && typeof k.constanceUnreserve === "function") { unreserveHost = k; return k }
    }
    return null
  }
  Component.onCompleted: unreserveHost = constanceUnreserveHost()
  readonly property var unreservePending: {
    var h = unreserveHost || constanceUnreserveHost()
    return h ? h.constanceUnreserveList : null
  }
  function constanceUnreserveClick() {
    var h = constanceUnreserveHost()
    if (!h) return
    var p = h.constanceUnreserveList
    if (p && p.count > 0) h.constanceUnreserve(["--yes"])
    else h.constanceUnreserve(["--json"])
  }

  // The job board: one compact card per job (and per task she queued for this project). Click a card
  // for its full prompt and report.
  Column {
    visible: (root.constanceBoard.cards || []).length > 0 && (!root.constanceFinished || root.constanceLastOpen)
    width: parent.width
    spacing: Style.space(6)
    Item {
      width: parent.width
      height: Math.max(jobsHeader.implicitHeight, jobsActions.height)
      PanelSectionHeader {
        id: jobsHeader
        anchors.left: parent.left
        anchors.right: jobsActions.left
        anchors.rightMargin: Style.space(8)
        anchors.verticalCenter: parent.verticalCenter
        text: (root.constanceJobsCollapsed ? "▸ " : "▾ ") + "JOBS" + (((root.constanceBoard.cards || []).length) ? " (" + (root.constanceBoard.cards || []).length + ")" : "")
        MouseArea { anchors.fill: parent; cursorShape: Qt.PointingHandCursor; onClicked: root.constanceJobsCollapsed = !root.constanceJobsCollapsed }
      }
      Row {
        id: jobsActions
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        spacing: Style.space(6)
        MiniChip {
          root: panelRoot
          label: (unreservePending && unreservePending.count > 0) ? "Clear " + unreservePending.count : "Clear stuck"
          strong: !!(unreservePending && unreservePending.count > 0)
          tint: (unreservePending && unreservePending.count > 0) ? root.orange : root.foreground
          tip: unreservePending === null ? "List the stuck jobs and the files their reservations hold"
               : (unreservePending.count > 0 ? "Clear " + unreservePending.count + (unreservePending.count === 1 ? " stuck reservation" : " stuck reservations") + " for good"
                                           : "Nothing is stuck; click to check again")
          onClicked: constanceUnreserveClick()
        }
      }
    }
    // What the first "Clear stuck" click listed: the stuck jobs and the files they hold, shown
    // until the second click (--yes) clears them or the next --json replaces the list.
    Column {
      visible: unreservePending !== null
      width: parent.width
      spacing: Style.space(2)
      Text {
        visible: unreservePending !== null && unreservePending.count === 0
        width: parent.width
        textFormat: Text.PlainText
        wrapMode: Text.WordWrap
        text: "Nothing stuck."
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
      }
      Repeater {
        model: unreservePending ? unreservePending.lines : []
        Text {
          required property var modelData
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.WordWrap
          text: String(modelData)
          color: root.orange
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
      }
    }
    Flow {
      id: cardFlow
      visible: !root.constanceJobsCollapsed
      width: parent.width
      spacing: Style.space(6)
      readonly property real half: Math.floor((width - spacing) / 2)
      Repeater {
        model: root.constanceBoard.cards || []
        Rectangle {
          id: jobCard
          required property var modelData
          readonly property bool open: modelData.id !== null && root.constanceCardOpen === modelData.id
          readonly property bool stuck: !!modelData.stuck
          // "refused: <reason>" splits into the pill's word and a line of its own.
          readonly property string statusWord: String(modelData.status || "").split(":")[0]
          readonly property string statusWhy: { var s = String(modelData.status || ""); var i = s.indexOf(":"); return i < 0 ? "" : s.slice(i + 1).trim() }
          readonly property color tint: stuck ? root.orange : root.constanceStatusColor(statusWord)
          // Where the job was routed: "model: X · pool: Y · " ahead of the why line,
          // only the non-empty parts; a missing route leaves the line exactly as before.
          function whyHereText() {
            var r = modelData.route || {};
            var bits = [];
            if (r.model) bits.push("model: " + r.model);
            if (r.pool) bits.push("pool: " + r.pool);
            return "why here: " + (bits.length ? bits.join(" · ") + " · " : "") + modelData.routeWhy;
          }
          width: open ? cardFlow.width : cardFlow.half
          height: cardCol.implicitHeight + Style.space(14)
          radius: Style.cornerRadius
          color: cardArea.containsMouse && modelData.id !== null ? root.soft(Color.accent, 0.08) : jobCard.stuck ? root.soft(root.orange, 0.08) : root.soft(root.foreground, 0.04)
          border.width: jobCard.stuck ? 2 : 1
          border.color: open ? root.soft(Color.accent, 0.7) : jobCard.stuck ? root.orange : root.soft(jobCard.tint, modelData.status === "running" ? 0.7 : 0.3)
          MouseArea {
            id: cardArea
            anchors.fill: parent
            enabled: jobCard.modelData.id !== null
            hoverEnabled: true
            cursorShape: enabled ? Qt.PointingHandCursor : Qt.ArrowCursor
            onClicked: root.openConstanceCard(jobCard.modelData.id)
          }
          Column {
            id: cardCol
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.margins: Style.space(7)
            spacing: Style.space(3)
            // Every card line sits in this Column (never anchored or placed by x/y),
            // so the card grows with its lines: bin/job-card-layout-qml.test.mjs.
            // The header is a Row: the pill holds only the short status word.
            Row {
              width: parent.width
              spacing: Style.space(6)
              Text {
                id: cardWho
                width: parent.width - cardPill.width - parent.spacing
                height: Math.max(implicitHeight, cardPill.height)
                verticalAlignment: Text.AlignVCenter
                textFormat: Text.PlainText
                elide: Text.ElideRight
                text: (jobCard.modelData.id !== null ? "#" + jobCard.modelData.id + "  " : "") + jobCard.modelData.worker
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                font.bold: true
              }
              Rectangle {
                id: cardPill
                y: Math.max(0, (cardWho.height - height) / 2)
                width: pillText.implicitWidth + Style.space(10)
                height: pillText.implicitHeight + Style.space(2)
                radius: height / 2
                color: root.soft(jobCard.tint, 0.18)
                Text { id: pillText; anchors.centerIn: parent; textFormat: Text.PlainText; text: jobCard.stuck ? "stuck" : jobCard.statusWord; color: jobCard.tint; font.family: root.fontFamily; font.pixelSize: Style.font.caption }
              }
            }
            // A refused job's reason ("refused: rate limited (429) ...") is its own
            // wrapped line, so it can never draw over the worker or the title.
            Text {
              visible: jobCard.statusWhy !== ""
              width: parent.width
              textFormat: Text.PlainText
              wrapMode: Text.WordWrap
              maximumLineCount: jobCard.open ? 4 : 2
              elide: Text.ElideRight
              text: jobCard.statusWhy
              color: root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
            }
            Text {
              width: parent.width
              textFormat: Text.PlainText
              wrapMode: Text.WordWrap
              maximumLineCount: jobCard.open ? 4 : 2
              elide: Text.ElideRight
              text: jobCard.modelData.title
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
            }
            // Stuck: why, in orange, open or closed. After a handoff: who the Lead Chef replaced.
            Text {
              visible: jobCard.stuck || (jobCard.open && !!jobCard.modelData.handedFrom)
              width: parent.width
              textFormat: Text.PlainText
              wrapMode: Text.WordWrap
              maximumLineCount: 2
              elide: Text.ElideRight
              text: jobCard.stuck ? "Stuck: " + jobCard.modelData.stuck : "Took over from " + jobCard.modelData.handedFrom
              color: jobCard.stuck ? root.orange : root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
            }
            // Host-level job (no sandbox): why, in red, one line, open or closed.
            Text {
              visible: !!jobCard.modelData.host
              width: parent.width
              textFormat: Text.PlainText
              maximumLineCount: 1
              elide: Text.ElideRight
              text: "Host: no sandbox for this job — " + (jobCard.modelData.levelWhy || "no reason given")
              color: root.red
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
            }
            // Give it to the Lead Chef: on every running card the Lead Chef doesn't already have; filled orange when stuck.
            MiniChip {
              visible: !!jobCard.modelData.canTakeOver && !root.constance.practice
              root: panelRoot
              label: "Give it to the Lead Chef"
              strong: jobCard.stuck
              tint: jobCard.stuck ? root.orange : root.foreground
              tip: "Stop " + jobCard.modelData.worker + " and let the Lead Chef finish this job in the same folder, with its partial changes and log. Same sandbox, guardrails and review."
              onClicked: root.constanceTakeOver(jobCard.modelData.id)
            }
            // Closed: worker, title and the status word only. Time, tokens, items and
            // files open with the card (queued tasks can't open, so theirs stays).
            Text {
              visible: jobCard.open || jobCard.modelData.id === null
              width: parent.width
              textFormat: Text.PlainText
              elide: Text.ElideRight
              text: [root.constanceCardTime(jobCard.modelData), jobCard.modelData.tokensText,
                     jobCard.modelData.items && jobCard.modelData.items.length ? "item " + jobCard.modelData.items.join(", ") : "",
                     jobCard.modelData.files.length ? jobCard.modelData.files.join(", ") : "read-only"].filter(function(p) { return p !== "" }).join(" · ")
              color: root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
            }
            Text {
              visible: (jobCard.modelData.routeWhy || "") !== ""
              width: parent.width
              textFormat: Text.PlainText
              maximumLineCount: 1
              elide: Text.ElideRight
              text: jobCard.whyHereText()
              color: root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
            }
            Text {
              visible: jobCard.open && text !== ""
              width: parent.width
              textFormat: Text.PlainText
              elide: Text.ElideRight
              text: jobCard.modelData.result || ""
              color: jobCard.modelData.status === "conflict" || jobCard.modelData.status === "sent back" ? root.red : root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
            }
            // Opened: the full prompt and report, selectable, with Copy.
            Row {
              visible: jobCard.open
              width: parent.width
              topPadding: Style.space(6)
              spacing: Style.space(8)
              TextEdit {
                id: detailText
                width: parent.width - detailCopy.width - parent.spacing
                readOnly: true
                selectByMouse: true
                textFormat: TextEdit.PlainText
                wrapMode: TextEdit.Wrap
                text: jobCard.open ? root.constanceJobReport(root.constanceJobDetail) + (root.constanceJobDetail && root.constanceJobDetail.prompt ? "\n\nPrompt:\n" + root.constanceJobDetail.prompt : "") : ""
                color: root.foreground
                selectionColor: root.soft(Color.accent, 0.35)
                selectedTextColor: root.foreground
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                onActiveFocusChanged: root.constanceTyping = activeFocus
                Keys.onEscapePressed: { detailText.deselect(); detailText.focus = false; keyCatcher.forceActiveFocus() }
              }
              CopyChip {
                id: detailCopy
                root: panelRoot
                tip: "Copy the report and full prompt"
                onCopy: root.copyText(detailText.text)
              }
            }
          }
        }
      }
    }
    // Token totals (bin/constance-tokens.mjs): this goal by agent, and today.
    Text {
      visible: !root.constanceJobsCollapsed && text !== ""
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: (root.constance.tokens && root.constance.tokens.line) ? "Tokens: " + root.constance.tokens.line : ""
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
  }

  // Scorecard: how each worker's reviewed jobs went, and the "use it or lose it" spare switch.
  Column {
    width: parent.width
    spacing: Style.space(6)
    PanelSectionHeader { width: parent.width; text: "SCORECARD" }
    Repeater {
      model: root.constanceScorecard.rows || []
      delegate: Column {
        required property var modelData
        width: parent.width
        spacing: Style.space(1)
        Text {
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.WordWrap
          text: modelData.line || ""
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
        Text {
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.WordWrap
          text: modelData.hint || ""
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
      }
    }
    Repeater {
      model: root.constanceScorecard.idle || []
      delegate: Text {
        required property var modelData
        width: parent.width
        textFormat: Text.PlainText
        wrapMode: Text.WordWrap
        text: (modelData.agent || "") === "" ? "sits idle: " + (modelData.reason || "") : modelData.agent[0].toUpperCase() + modelData.agent.slice(1) + " sits idle: " + (modelData.reason || "")
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
      }
    }
    Text {
      visible: (root.constanceScorecard.rows || []).length === 0 && (root.constanceScorecard.idle || []).length === 0
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: "No reviewed jobs yet."
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
    Text {
      visible: text !== ""
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: root.constanceScorecard.spare || ""
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
  }

  // Scoreboard: job outcomes per agent (and per agent+model) over this goal, today or this
  // week, straight from status.board.scoreboard (bin/constance-scoreboard.mjs). Null numbers
  // are honest gaps — "n/a" with a note, never zeroed.
  Column {
    id: scoreboardBlock
    readonly property var ranges: (root.constanceBoard && root.constanceBoard.scoreboard && root.constanceBoard.scoreboard.ranges) || []
    property string scoreboardRange: "goal"
    readonly property var range: {
      for (var i = 0; i < ranges.length; i++) if (String(ranges[i].range) === scoreboardRange) return ranges[i]
      return ranges.length ? ranges[0] : null
    }
    visible: ranges.length > 0
    width: parent.width
    spacing: Style.space(6)
    function num(v) { return (typeof v === "number" && isFinite(v)) ? v : "n/a" }
    function rowLine(r) {
      var head = (r.agent === null || r.agent === undefined) ? "Total" : String(r.agent)
      if (r.agent !== null && r.agent !== undefined) head += " · " + (r.model === null || r.model === undefined ? "all models" : String(r.model))
      return head + " · " + num(r.jobs) + " jobs · " + num(r.accepted) + " accepted · " + num(r.sentBack) + " sent back"
        + " · " + (r.timeMs === null || r.timeMs === undefined ? "n/a" : root.constanceTook(r.timeMs))
        + " · " + (r.tokens === null || r.tokens === undefined ? "n/a" : root.fmtTokens(r.tokens)) + " tokens"
    }
    function rowTip(r, sep) {
      var notes = Array.isArray(r.notes) ? r.notes.join(sep === undefined ? "; " : sep) : ""
      var missing = r.timeMs === null || r.timeMs === undefined || r.tokens === null || r.tokens === undefined
      return missing ? "not recorded for this job" + (notes ? ": " + notes : "") : notes
    }
    Item {
      width: parent.width
      height: Math.max(sbHeader.implicitHeight, sbChips.height)
      PanelSectionHeader { id: sbHeader; anchors.left: parent.left; anchors.verticalCenter: parent.verticalCenter; text: "SCOREBOARD" }
      Row {
        id: sbChips
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        spacing: Style.space(4)
        Repeater {
          model: scoreboardBlock.ranges
          MiniChip {
            required property var modelData
            root: panelRoot
            label: modelData.label || String(modelData.range || "")
            on: scoreboardBlock.scoreboardRange === String(modelData.range)
            onClicked: scoreboardBlock.scoreboardRange = String(modelData.range)
          }
        }
      }
    }
    Text {
      visible: !!scoreboardBlock.range && (scoreboardBlock.range.rows || []).length === 0
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: "No jobs in this range yet."
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
    Repeater {
      model: scoreboardBlock.range && scoreboardBlock.range.rows ? scoreboardBlock.range.rows : []
      Item {
        id: sbRow
        required property var modelData
        readonly property string tipText: scoreboardBlock.rowTip(modelData)
        width: parent.width
        height: sbRowText.implicitHeight
        Text {
          id: sbRowText
          anchors.left: parent.left
          anchors.right: parent.right
          textFormat: Text.PlainText
          wrapMode: Text.WordWrap
          text: scoreboardBlock.rowLine(sbRow.modelData)
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
        MouseArea {
          id: sbRowArea
          anchors.fill: parent
          hoverEnabled: true
          cursorShape: sbRow.tipText !== "" ? Qt.PointingHandCursor : Qt.ArrowCursor
        }
        PanelToolTip { visible: sbRowArea.containsMouse && sbRow.tipText !== ""; text: sbRow.tipText; fontFamily: root.fontFamily }
      }
    }
    Item {
      id: sbTotals
      visible: !!scoreboardBlock.range && !!scoreboardBlock.range.totals && (scoreboardBlock.range.rows || []).length > 0
      readonly property string tipText: scoreboardBlock.range && scoreboardBlock.range.totals ? scoreboardBlock.rowTip(scoreboardBlock.range.totals, "\n") : ""
      width: parent.width
      height: sbTotalsText.implicitHeight
      Text {
        id: sbTotalsText
        anchors.left: parent.left
        anchors.right: parent.right
        textFormat: Text.PlainText
        wrapMode: Text.WordWrap
        text: scoreboardBlock.range && scoreboardBlock.range.totals ? scoreboardBlock.rowLine(scoreboardBlock.range.totals) : ""
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
        font.bold: true
      }
      MouseArea {
        id: sbTotalsArea
        anchors.fill: parent
        hoverEnabled: true
        acceptedButtons: Qt.NoButton
      }
      PanelToolTip { visible: sbTotalsArea.containsMouse && sbTotals.tipText !== ""; text: sbTotals.tipText; fontFamily: root.fontFamily }
    }
  }

  // The tokens-per-1% trend across finished goals: one small calm line, hidden
  // until at least one goal's leverage could be measured.
  Text {
    visible: goalTrendText !== ""
    width: parent.width
    textFormat: Text.PlainText
    wrapMode: Text.WordWrap
    text: goalTrendText
    color: root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
  }

  // History: past goals over the days, newest first.
  Column {
    visible: (root.constanceBoard.history || []).length > 0
    width: parent.width
    spacing: Style.space(6)
    PanelSectionHeader { width: parent.width; text: "HISTORY" }
    Repeater {
      model: (root.constanceBoard.history || []).slice(0, root.constanceHistoryAll ? 30 : 5)
      Item {
        required property var modelData
        readonly property color tint: modelData.outcome === "done" ? root.green : (modelData.outcome === "needs you" || modelData.outcome === "couldn't finish" ? root.amber : root.dim)
        width: parent.width
        height: histGoal.implicitHeight + histLine.implicitHeight + Style.space(2)
        Rectangle { id: histDot; anchors.left: parent.left; anchors.verticalCenter: histGoal.verticalCenter; width: Style.space(8); height: width; radius: width / 2; color: parent.tint }
        Text {
          id: histGoal
          anchors.left: histDot.right
          anchors.leftMargin: Style.space(8)
          anchors.right: parent.right
          textFormat: Text.PlainText
          elide: Text.ElideRight
          text: String(modelData.text || "").split("\n")[0]
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
        Text {
          id: histLine
          anchors.left: histGoal.left
          anchors.right: parent.right
          anchors.top: histGoal.bottom
          anchors.topMargin: Style.space(2)
          textFormat: Text.PlainText
          elide: Text.ElideRight
          text: root.constanceHistoryLine(modelData) + (modelData.dir ? " · " + root.shortPath(modelData.dir) : "")
            + (modelData.leverage && modelData.leverage.label ? " · " + modelData.leverage.label : "")
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
      }
    }
    Text {
      visible: (root.constanceBoard.history || []).length > 5
      textFormat: Text.PlainText
      text: root.constanceHistoryAll ? "Show less" : "Show all " + root.constanceBoard.history.length
      color: Color.accent
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
      MouseArea { anchors.fill: parent; cursorShape: Qt.PointingHandCursor; onClicked: root.constanceHistoryAll = !root.constanceHistoryAll }
    }
  }

  // The raw log, folded away by default; filters by job, worker and kind. Newest entry on top.
  Item {
    width: parent.width
    height: Math.max(logHeader.implicitHeight, copyAllChip.height, copySummaryChip.height, prodReportButton.height)
    PanelSectionHeader {
      id: logHeader
      anchors.left: parent.left; anchors.right: prodReportButton.left; anchors.rightMargin: Style.space(8); anchors.verticalCenter: parent.verticalCenter
      text: (root.constanceLogOpen ? "▾ " : "▸ ") + "LOG" + ((root.constance.log || []).length ? " (" + (root.constance.log || []).length + ")" : "")
      MouseArea { anchors.fill: parent; cursorShape: Qt.PointingHandCursor; onClicked: root.constanceLogOpen = !root.constanceLogOpen }
    }
    CopyChip {
      id: copySummaryChip
      visible: (root.constance.log || []).length > 0
      root: panelRoot
      anchors.right: copyAllChip.left
      anchors.rightMargin: Style.space(8)
      anchors.verticalCenter: parent.verticalCenter
      label: "Copy summary"
      tip: "Copy a short report: goals, checklist, failed jobs, leverage and the last 30 log lines"
      onCopy: root.copyConstanceSummary()
    }
    ProdReportButton {
      id: prodReportButton
      anchors.right: copySummaryChip.left
      anchors.rightMargin: Style.space(8)
      anchors.verticalCenter: parent.verticalCenter
      stateDir: root.constanceDir
      instanceEnv: root.constanceInstanceEnv()
      foreground: root.foreground
      dim: root.dim
      fontFamily: root.fontFamily
    }
    CopyChip {
      id: copyAllChip
      visible: (root.constance.log || []).length > 0
      root: panelRoot
      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      label: "Copy all"
      tip: "Copy the whole log as text, every practice prompt in full"
      onCopy: root.copyConstanceLog()
    }
  }
  Column {
    visible: root.constanceLogOpen
    width: parent.width
    spacing: Style.space(4)
    LogFilterRow { title: "Job"; values: root.constanceLogFilters.jobs; picked: root.constanceLogJob; labelFor: function(v) { return "#" + v }; onPick: function(v) { root.constanceLogJob = v } }
    LogFilterRow { title: "Worker"; values: root.constanceLogFilters.workers; picked: root.constanceLogWorker; onPick: function(v) { root.constanceLogWorker = v } }
    LogFilterRow { title: "Kind"; values: root.constanceLogFilters.kinds; picked: root.constanceLogKind; onPick: function(v) { root.constanceLogKind = v } }
    LogFilterRow { title: "Group"; values: ["job", "worker", "kind"]; picked: root.constanceLogGroup; labelFor: function(v) { return v.charAt(0).toUpperCase() + v.slice(1) }; onPick: function(v) { root.constanceLogGroup = v } }
  }
  Text {
    visible: root.constanceLogOpen && root.constanceLogShown.length === 0
    width: parent.width
    textFormat: Text.PlainText
    text: (root.constance.log || []).length ? "Nothing matches those filters." : "Nothing yet."
    color: root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
  }
  Column {
    visible: root.constanceLogOpen && root.constanceLogGroup === ""
    width: parent.width
    spacing: Style.space(6)
    HoverHandler { onHoveredChanged: root.constanceLogPointing = hovered }
    Repeater {
      model: root.constanceLogOpen ? root.constanceLogShown : []
      ConstanceLogEntry { }
    }
  }
  // Grouped view (Group row above): the same filtered lines split into one
  // collapsible group per distinct value, each with its own Copy all.
  Column {
    visible: root.constanceLogOpen && root.constanceLogGroup !== ""
    width: parent.width
    spacing: Style.space(8)
    HoverHandler { onHoveredChanged: root.constanceLogPointing = hovered }
    Repeater {
      model: root.constanceLogOpen ? root.constanceLogGroups : []
      Item {
        id: logGroup
        required property var modelData
        readonly property bool folded: !!root.constanceLogCollapsed[modelData.key]
        width: parent.width
        height: groupHeader.height + (folded ? 0 : groupEntries.implicitHeight + Style.space(4))
        Item {
          id: groupHeader
          width: parent.width
          height: Math.max(groupLabel.implicitHeight, groupCopy.height)
          Text {
            id: groupLabel
            anchors.left: parent.left
            anchors.right: groupCopy.left
            anchors.rightMargin: Style.space(8)
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            elide: Text.ElideRight
            text: (logGroup.folded ? "▸ " : "▾ ") + logGroup.modelData.label + " (" + logGroup.modelData.entries.length + ")"
            color: root.foreground
            font.family: root.fontFamily
            font.pixelSize: Style.font.caption
            MouseArea { anchors.fill: parent; cursorShape: Qt.PointingHandCursor; onClicked: root.toggleConstanceLogGroup(logGroup.modelData.key) }
          }
          MiniChip {
            id: groupCopy
            root: panelRoot
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            label: "Copy all"
            tip: "Copy this group's log lines as text"
            onClicked: root.copyConstanceLogGroup(logGroup.modelData)
          }
        }
        Column {
          id: groupEntries
          visible: !logGroup.folded
          anchors.top: groupHeader.bottom
          anchors.topMargin: Style.space(4)
          width: parent.width
          spacing: Style.space(6)
          Repeater {
            model: logGroup.modelData.entries
            ConstanceLogEntry { }
          }
        }
      }
    }
  }

  // Agents in three groups: who she can use now, who is waiting on a limit to reset (with
  // when), and who can't be used at all — collapsed to a count until asked.
  Column {
    width: parent.width
    spacing: Style.space(8)
    PanelSectionHeader { width: parent.width; text: "AGENTS" }
    // Copies: how many run of how many allowed, why any are held, and the owner's limit (− / +).
    Repeater {
      model: root.constance.copies || []
      Item {
        required property var modelData
        width: parent.width
        height: Math.max(copiesText.implicitHeight, copiesStep.height)
        Text {
          id: copiesText
          anchors.left: parent.left
          anchors.right: copiesStep.left
          anchors.rightMargin: Style.space(8)
          anchors.verticalCenter: parent.verticalCenter
          textFormat: Text.PlainText
          wrapMode: Text.WordWrap
          text: root.constanceCopiesLine(modelData)
          color: modelData.held > 0 ? root.foreground : root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
        Row {
          id: copiesStep
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(6)
          Repeater {
            model: [{ glyph: "\u2212", delta: -1 }, { glyph: "+", delta: 1 }]
            Rectangle {
              required property var modelData
              width: Style.space(22); height: Style.space(20); radius: Style.cornerRadius
              color: root.track
              Text { anchors.centerIn: parent; textFormat: Text.PlainText; text: modelData.glyph; color: root.foreground; font.family: root.fontFamily; font.pixelSize: Style.font.caption }
              MouseArea {
                id: stepArea
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: root.writeSetting(["maxCopies", String(Math.max(1, Math.min(20, Number(copiesStep.parent.modelData.limit) + modelData.delta))), copiesStep.parent.modelData.agent])
              }
              PanelToolTip { visible: stepArea.containsMouse; text: "Most copies she may run at once (1–20; 20 is a configured ceiling Devin hasn't confirmed: a copy it refuses waits). New copies start a few seconds apart, as soon as the machine has enough free memory."; fontFamily: root.fontFamily }
            }
          }
        }
      }
    }
    ConstanceAgentRow {
      visible: !!root.constanceGroups.me
      modelData: root.constanceGroups.me || ({ id: "claude" })
    }

    PanelSectionHeader { width: parent.width; text: "READY" }
    Repeater {
      model: root.constanceGroups.ready
      ConstanceAgentRow { }
    }
    Text {
      visible: root.constanceGroups.ready.length === 0
      width: parent.width
      textFormat: Text.PlainText
      text: "none"
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }

    PanelSectionHeader { width: parent.width; text: "WAITING" }
    Repeater {
      model: root.constanceGroups.waiting
      ConstanceAgentRow { }
    }
    Text {
      visible: root.constanceGroups.waiting.length === 0
      width: parent.width
      textFormat: Text.PlainText
      text: "none"
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }

    PanelSectionHeader { width: parent.width; text: "NEEDS A SETTING" }
    Repeater {
      model: constanceSettingRows
      ConstanceAgentRow { }
    }
    Text {
      visible: constanceSettingRows.length === 0
      width: parent.width
      textFormat: Text.PlainText
      text: "none"
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }

    Item {
      width: parent.width
      height: cantHead.implicitHeight + Style.space(4)
      Text {
        id: cantHead
        textFormat: Text.PlainText
        text: "CAN'T USE (" + constanceCantRows.length + ") " + (root.constanceCantOpen ? "▾" : "▸")
        color: Qt.darker(root.foreground, 1.4)
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
        font.bold: true
        topPadding: Math.ceil(Style.font.caption * 0.15)
      }
      MouseArea {
        anchors.fill: parent
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor
        onClicked: root.constanceCantOpen = !root.constanceCantOpen
      }
    }
    Column {
      visible: root.constanceCantOpen && constanceCantRows.length > 0
      width: parent.width
      spacing: Style.space(4)
      Repeater {
        model: constanceCantRows
        ConstanceAgentRow { }
      }
    }
  }
}
