import QtQuick
import Quickshell.Io
import qs.Commons
import qs.Ui
import "panel/widgets"

// Agent detail section, split out of Panel.qml unchanged: the data notices, fix
// tile, LIMITS / ACCOUNTS / Resets / MODELS / tokens-by-day / 30-day history.
// `root` is the Panel root item; `column` is its scroll column, needed only for
// the `width: column.width` references inside the rows.
Column {
  property var root
  property var column

  spacing: Style.space(12)
  width: parent.width
  visible: root.showDetail

  // Agents whose own CLI reports a live model list: exactly the keys of
  // COMMANDS in bin/live-models.mjs (also the agents refresh-models.mjs runs).
  readonly property var liveModelAgents: ["antigravity", "grok", "opencode", "devin", "kiro", "codex"]
  readonly property bool hasLiveModels: liveModelAgents.indexOf(String(root.agent && root.agent.id ? root.agent.id : "")) >= 0

  // One meter row: title and % used, the bar, and the reset countdown.
  component LimitRow: Column {
    id: lr
    property var limit: ({})
    spacing: Style.space(4)

    Item {
      width: parent.width
      height: pctText.implicitHeight
      Text {
        textFormat: Text.PlainText
        text: limit.title
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
      }
      Text {
        id: pctText
        anchors.right: parent.right
        textFormat: Text.PlainText
        text: Math.round(limit.percent * 100) + "% used" + (limit.unsure || root.dataStale ? " · unsure" : "")
        color: root.tintFor(limit.percent, !!limit.unsure || root.dataStale)
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
        font.bold: true
      }
    }
    Rectangle {
      width: parent.width
      height: Style.space(10)
      radius: height / 2
      color: root.track
      Rectangle {
        width: Math.max(limit.percent > 0 ? height : 0, parent.width * root.clamp(limit.percent, 0, 1))
        height: parent.height
        radius: height / 2
        color: root.tintFor(limit.percent, !!limit.unsure || root.dataStale)
      }
    }
    Text {
      visible: !!limit.note
      textFormat: Text.PlainText
      text: limit.note || ""
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
    Text {
      textFormat: Text.PlainText
      text: {
        var c = root.countdown(limit.resetsAt)
        var a = root.resetClock(limit.resetsAt)
        // No reset time yet (an untouched Antigravity bucket): the collector's plain note, never an invented time.
        if (c === "") return limit.resetNote || ""
        return a !== "" ? c + " · " + a : c
      }
      visible: text !== ""
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
  }

  // A small red-flag note when this tab's data couldn't be read or didn't
  // match what's expected. Details are in collector.log.
  Text {
    visible: root.showDetail && String(root.agent.dataWarning || "") !== ""
    width: parent.width
    textFormat: Text.PlainText
    text: "\u26a0 Data looks wrong - details in collector.log"
    color: root.amber
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
    elide: Text.ElideRight
  }

  // Plan / free-tier note: what the agent's own tool reports, text from models.json.
  Text {
    visible: root.showDetail && String(root.agent.planNote || "") !== ""
    width: parent.width
    textFormat: Text.PlainText
    text: root.agent ? String(root.agent.planNote || "") : ""
    color: root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
    wrapMode: Text.WordWrap
  }

  // What this tab cannot read, said plainly (only while it has no meters of its own to show).
  Text {
    visible: root.showDetail && String(root.agent.cantRead || "") !== ""
    width: parent.width
    textFormat: Text.PlainText
    text: root.agent ? String(root.agent.cantRead || "") : ""
    color: root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
    wrapMode: Text.WordWrap
  }

  // One-line status, never an error card.
  Text {
    visible: root.showDetail && String(root.agent.status || "") !== ""
    width: parent.width
    textFormat: Text.PlainText
    text: root.agent ? String(root.agent.status || "") : ""
    color: root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
    elide: Text.ElideRight
  }

  // Claude's last sign-in renewal, only when it was not already fresh.
  Text {
    readonly property var renewal: root.agent && root.agent.id === "claude" ? root.agent.loginRenew : null
    visible: root.showDetail && renewal !== null && renewal !== undefined && String(renewal.result || "") !== "fresh"
    width: parent.width
    textFormat: Text.PlainText
    text: {
      if (!renewal || typeof renewal !== "object") return ""
      var attempt = renewal
      var result = String(renewal.result || "")
      if (result === "fresh") return ""
      if (result === "cooldown") {
        if (renewal.lastAttempt && typeof renewal.lastAttempt === "object" && !Array.isArray(renewal.lastAttempt))
          attempt = renewal.lastAttempt
        else
          return "Sign-in renewal on cooldown"
      }

      var attemptResult = String(attempt.result || "")
      var at = Number(attempt.at)
      var when = ""
      if (Number.isFinite(at) && at > 0) {
        var minutes = Math.max(0, Math.floor((Date.now() - at) / 60000))
        when = minutes < 1 ? "just now" : minutes + " min ago"
      }
      var age = when ? " " + when : ""
      if (attemptResult === "renewed") return "Sign-in renewed" + age
      if (attemptResult === "still-expired") return "Sign-in still expired" + age
      if (attemptResult === "failed") return "Sign-in renewal failed" + age
      if (attemptResult === "no-cli") return "No Claude CLI found"
      if (attemptResult === "no-login") return "No Claude login found"
      return "Sign-in renewal status unavailable"
    }
    color: root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
    elide: Text.ElideRight
  }

  // An unsure tab says why it isn't green.
  Text {
    visible: root.showDetail && root.unsureReason(root.agent) !== ""
    width: parent.width
    textFormat: Text.PlainText
    text: "Unsure: " + root.unsureReason(root.agent)
    color: root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
    wrapMode: Text.WordWrap
  }

  // A gray tab says why it has no data.
  Text {
    visible: root.showDetail && root.grayReason(root.agent) !== ""
    width: parent.width
    textFormat: Text.PlainText
    text: root.grayReason(root.agent)
    color: root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
    wrapMode: Text.WordWrap
  }

  // ...and one small button that goes straight to the fix (a small tile-styled button).
  Rectangle {
    id: fixTile
    readonly property var fix: root.grayFix(root.agent)
    visible: root.showDetail && fix !== null
    width: fixLabel.implicitWidth + Style.space(22)
    height: fixLabel.implicitHeight + Style.space(14)
    radius: Style.cornerRadius
    color: fixArea.containsMouse ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.14) : Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.05)
    Text {
      id: fixLabel
      anchors.centerIn: parent
      textFormat: Text.PlainText
      text: fixTile.fix ? fixTile.fix.label : ""
      color: fixArea.containsMouse ? Color.accent : root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.bodySmall
      font.bold: true
    }
    MouseArea { id: fixArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: root.runFix(fixTile.fix) }
    PanelToolTip { visible: fixArea.containsMouse && fixTile.fix !== null; text: fixTile.fix ? fixTile.fix.tip : ""; fontFamily: root.fontFamily }
  }

  PanelSeparator { foreground: root.foreground; visible: root.showDetail }

  // ---------------- Limits
  Column {
    visible: root.showDetail && !root.hasAccounts && (root.agent.limits || []).length > 0
    width: parent.width
    spacing: Style.space(10)

    PanelSectionHeader { width: parent.width; text: "LIMITS" }

    Repeater {
      model: root.agent ? (root.agent.limits || []) : []

      LimitRow {
        required property var modelData
        limit: modelData
        width: column.width
      }            }
  }

  // ---------------- Accounts: one block per account, active one marked
  Column {
    visible: root.showDetail && root.hasAccounts
    width: parent.width
    spacing: Style.space(12)

    PanelSectionHeader { width: parent.width; text: "ACCOUNTS" }

    Repeater {
      model: root.hasAccounts ? root.agent.accounts : []

      Column {
        id: acct
        required property var modelData
        required property int index
        width: column.width
        spacing: Style.space(8)

        PanelSeparator { foreground: root.foreground; visible: acct.index > 0 }

        Item {
          width: parent.width
          height: Math.max(acctName.implicitHeight, activeTag.implicitHeight)
          Row {
            spacing: Style.space(8)
            anchors.verticalCenter: parent.verticalCenter
            Text {
              id: acctName
              textFormat: Text.PlainText
              text: acct.modelData.label
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.body
              font.bold: true
            }
            Text {
              anchors.baseline: acctName.baseline
              textFormat: Text.PlainText
              text: acct.modelData.plan
              color: root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
            }
          }
          Text {
            id: activeTag
            visible: !!acct.modelData.active
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: "ACTIVE"
            color: root.green
            font.family: root.fontFamily
            font.pixelSize: Style.font.caption
            font.bold: true
          }
        }

        Repeater {
          model: acct.modelData.limits || []
          LimitRow {
            required property var modelData
            limit: modelData
            width: column.width
          }
        }
        Text {
          visible: (acct.modelData.limits || []).length === 0
          textFormat: Text.PlainText
          text: "No limits reported for this account."
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
      }
    }
  }

  // ---------------- Banked limit resets: only when the account has them
  Item {
    visible: root.showDetail && !!root.agent.resets && Number(root.agent.resets.left) > 0
    width: parent.width
    height: visible ? resetsLabel.implicitHeight : 0
    Text {
      id: resetsLabel
      textFormat: Text.PlainText
      text: "Resets"
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.body
    }
    Text {
      anchors.right: parent.right
      textFormat: Text.PlainText
      text: {
        var r = root.agent && root.agent.resets ? root.agent.resets : null
        if (!r) return ""
        var t = r.left + " left"
        var d = new Date(String(r.expiresAt || ""))
        if (!isNaN(d.getTime()))
          t += " · use by " + ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][d.getMonth()] + " " + d.getDate()
        return t
      }
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.body
      font.bold: true
    }
  }

  // ---------------- Models: every model this agent can use. Unused ones
  // are dimmed with a 0; ones the plan can't use say "unavailable" (never 0).
  Column {
    visible: root.showDetail && root.allModelRows(root.agent).length > 0
    width: parent.width
    id: modelsSection
    spacing: Style.space(6)

    // One calm line when a refresh fails; cleared by the next try or a good exit.
    property string modelsRefreshError: ""

    // How many model rows the collector marked isNew (live CLI list entries
    // models.json doesn't know yet); newModels on the agent wins when present.
    readonly property int newModelsCount: {
      if (!root.agent) return 0
      var n = Number(root.agent.newModels)
      if (!isNaN(n)) return n
      var rows = root.agent.models || []
      var c = 0
      for (var i = 0; i < rows.length; i++) if (rows[i] && rows[i].isNew === true) c++
      return c
    }

    // Child of this Item (a Column), never a direct child of KeyboardPanel.
    Process {
      id: modelsRefresh
      running: false
      onExited: function(code) {
        modelsSection.modelsRefreshError = code === 0 ? "" : "Refresh didn't work (exit " + code + ")."
      }
    }

    Item {
      width: parent.width
      height: Math.max(modelsHeader.implicitHeight, refreshModels.visible ? refreshModels.implicitHeight : 0)

      PanelSectionHeader {
        id: modelsHeader
        anchors.left: parent.left
        anchors.verticalCenter: parent.verticalCenter
        text: "MODELS" + (root.agent && root.agent.modelScope ? " · " + String(root.agent.modelScope).toUpperCase() : "")
      }

      // Small text button, same style as the "more models" row below; only for
      // agents with a live list. Runs bin/refresh-models.mjs like the collector.
      Text {
        id: refreshModels
        visible: hasLiveModels
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        textFormat: Text.PlainText
        text: modelsRefresh.running ? "Refreshing…" : "Refresh models"
        color: refreshArea.containsMouse && !modelsRefresh.running ? root.foreground : root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
        MouseArea {
          id: refreshArea
          anchors.fill: parent
          hoverEnabled: true
          cursorShape: Qt.PointingHandCursor
          enabled: !modelsRefresh.running
          onClicked: {
            modelsSection.modelsRefreshError = ""
            modelsRefresh.command = ["node", root.pluginDir + "/bin/refresh-models.mjs", String(root.agent.id), "--notify", String(root.setting("notifyThreshold", 95)), "--volume", String(root.resetSound ? root.resetVolume : 0)]
            modelsRefresh.running = true
          }
        }
      }
    }

    // Freshness note for the models list, dim like the planNote caption above.
    Text {
      visible: root.showDetail && String(root.agent.modelsNote || "") !== ""
      width: parent.width
      textFormat: Text.PlainText
      text: root.agent ? String(root.agent.modelsNote || "") : ""
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
      wrapMode: Text.WordWrap
    }

    // One calm line pointing at Refresh when the live list has models we don't know yet.
    Text {
      visible: root.showDetail && !!root.agent && (root.agent.models || root.agent.newModels !== undefined) && modelsSection.newModelsCount > 0
      width: parent.width
      textFormat: Text.PlainText
      text: "New models available: press Refresh"
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
      wrapMode: Text.WordWrap
    }

    Text {
      visible: modelsSection.modelsRefreshError !== ""
      width: parent.width
      textFormat: Text.PlainText
      text: modelsSection.modelsRefreshError
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
      elide: Text.ElideRight
    }

    Repeater {
      model: root.modelRowsFor(root.agent)

      Item {
        id: modelRow
        required property var modelData
        readonly property string badge: root.removingText(modelData)
        width: column.width
        height: Math.max(modelName.implicitHeight, modelRight.implicitHeight) + Style.space(2)
        opacity: modelData.state === "used" ? 1 : 0.4

        Text {
          id: modelName
          width: parent.width - modelRight.implicitWidth - modelBadge.implicitWidth - Style.space(modelBadge.visible ? 22 : 12)
          textFormat: Text.PlainText
          text: modelData.name
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.body
          wrapMode: Text.WrapAnywhere
        }
        Text {
          id: modelBadge
          visible: modelRow.badge !== ""
          anchors.left: modelName.left
          anchors.leftMargin: Math.min(modelName.contentWidth, modelName.width) + Style.space(8)
          anchors.verticalCenter: modelName.verticalCenter
          textFormat: Text.PlainText
          text: modelRow.badge
          color: root.amber
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
        Text {
          id: modelRight
          anchors.right: parent.right
          textFormat: Text.PlainText
          text: modelData.state === "unavailable" ? "unavailable" : root.fmtTokens(modelData.total)
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.body
          font.italic: modelData.state === "unavailable"
        }
        MouseArea { id: modelHover; anchors.fill: parent; hoverEnabled: true; acceptedButtons: Qt.NoButton }
        PanelToolTip {
          visible: modelHover.containsMouse && (modelData.state === "used" || !!modelData.tip)
          fontFamily: root.fontFamily
          text: (modelData.tip ? modelData.tip + (modelData.state === "used" ? "\n" : "") : "") + (modelData.state !== "used" ? "" : "In " + root.fmtTokens(modelData.input) + " · out " + root.fmtTokens(modelData.output) + " · cache read " + root.fmtTokens(modelData.cacheRead) + " · cache write " + root.fmtTokens(modelData.cacheWrite))
        }
      }
    }

    // Long lists (Devin, OpenCode) stay short until you ask for the rest.
    Item {
      visible: root.allModelRows(root.agent).length > root.modelsCollapsedCount
      width: parent.width
      height: moreLabel.implicitHeight + Style.space(6)
      Text {
        id: moreLabel
        anchors.verticalCenter: parent.verticalCenter
        textFormat: Text.PlainText
        text: root.modelsExpanded ? "▾ Show fewer" : "▸ " + (root.allModelRows(root.agent).length - root.modelsCollapsedCount) + " more models"
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
      }
      MouseArea { anchors.fill: parent; cursorShape: Qt.PointingHandCursor; onClicked: root.modelsExpanded = !root.modelsExpanded }
    }
  }

  // ---------------- Tokens by day: collapsible, closed by default,
  // today's total stays visible in the header either way.
  Column {
    visible: root.showDetail && root.agent.hasTokens !== false
    width: parent.width
    spacing: Style.space(6)

    PanelSeparator { foreground: root.foreground }

    Item {
      width: parent.width
      height: dayHeader.implicitHeight + Style.space(10)

      Text {
        id: dayHeader
        anchors.verticalCenter: parent.verticalCenter
        textFormat: Text.PlainText
        text: (root.daysOpen ? "▾ " : "▸ ") + "TOKENS BY DAY"
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
        font.bold: true
      }
      Text {
        anchors.verticalCenter: parent.verticalCenter
        anchors.right: parent.right
        textFormat: Text.PlainText
        text: "Today " + root.fmtTokens(root.agent ? root.agent.today : 0)
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
        font.bold: true
      }
      MouseArea {
        anchors.fill: parent
        cursorShape: Qt.PointingHandCursor
        onClicked: root.daysOpen = !root.daysOpen
      }
    }

    Column {
      id: dayList
      visible: root.daysOpen
      width: parent.width
      spacing: Style.space(4)

      readonly property var days: root.agent ? (root.agent.days || []) : []
      readonly property real peak: {
        var p = 0
        for (var i = 0; i < days.length; i++) p = Math.max(p, Number(days[i].tokens) || 0)
        return p
      }

      Repeater {
        model: parent.days

        Item {
          required property var modelData
          required property int index
          readonly property bool isToday: index === dayList.days.length - 1
          width: column.width
          height: Style.space(20)

          Text {
            id: dName
            width: Style.space(48)
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: root.dayLabel(modelData.date, isToday)
            color: root.foreground
            font.family: root.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: isToday
          }
          Rectangle {
            anchors.verticalCenter: parent.verticalCenter
            x: dName.width + Style.space(6)
            width: Math.max(0, parent.width - dName.width - dTotal.width - Style.space(18)) * (dayList.peak > 0 ? (Number(modelData.tokens) || 0) / dayList.peak : 0)
            height: Style.space(6)
            radius: height / 2
            color: root.foreground
            opacity: 0.55
          }
          Text {
            id: dTotal
            width: Style.space(56)
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            horizontalAlignment: Text.AlignRight
            textFormat: Text.PlainText
            text: root.fmtTokens(modelData.tokens)
            color: root.foreground
            font.family: root.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: isToday
          }
        }
      }
    }
  }

  // ---------------- 30-day history: daily tokens for the last month in the tab chip's meter
  // color. Days the source didn't report stay empty; the whole block hides when there's no data.
  Column {
    id: historySection
    visible: root.showDetail && historyChart.hasData
    width: parent.width
    spacing: Style.space(4)

    Text {
      textFormat: Text.PlainText
      text: "Last 30 days"
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
    UsageChart {
      id: historyChart
      series: root.agent ? (root.agent.history || []) : []
      barColor: root.historyBarColor(root.agent)
      emptyColor: root.dim
      fontFamily: root.fontFamily
    }
  }
  }
