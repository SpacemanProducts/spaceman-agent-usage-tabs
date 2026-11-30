import QtQuick
import Quickshell.Io
import qs.Commons
import qs.Ui
import "usage-colors.js" as UsageColors

// Constance setup-check card (goal item 7): the same plain-words agent check
// `constance doctor` prints, inside the panel. "Check setup" runs
// `node <pluginDir>/bin/constance.mjs doctor --json` and renders one row per
// agent check (installed, version, signed in, limits readable, plan, models,
// sandbox ready): green when it passed, red when it failed (with the exact
// fix line), grey when it couldn't tell (the detail always says why).
// `root` is the Panel when hosted (it supplies the theme colors); without it
// the card falls back to the popup colors and the same usage palette.
// A failed run or unreadable JSON shows one calm status line, never nothing.
Item {
  id: doctorCard

  property var root
  property string pluginDir: ""

  property var rows: []        // the parsed doctor --json rows
  property var flat: []        // rows flattened for the Repeater (agent headers + check lines)
  property string statusError: ""

  readonly property string bin: pluginDir !== "" ? pluginDir + "/bin/constance.mjs" : ""
  readonly property bool busy: doctorRunner.running

  readonly property color fg: root ? root.foreground : Color.popups.text
  readonly property color panelBg: root ? root.panelBackground : Color.popups.background
  readonly property var usage: UsageColors.palette(panelBg, Color.background)
  readonly property color cGreen: root ? root.green : usage.low
  readonly property color cRed: root ? root.red : usage.high
  readonly property color cGrey: root ? root.dim : Qt.tint(fg, Qt.rgba(panelBg.r, panelBg.g, panelBg.b, 0.4))
  readonly property color cAmber: root ? root.amber : usage.mid
  readonly property string fontFamily: root ? root.fontFamily : Style.font.family

  // Display names mirror bin/constance-doctor.mjs's AGENTS table; an unknown
  // id (a newer agent) still shows its raw id rather than hiding the row.
  function agentName(id) {
    var names = {
      claude: "Claude Code", codex: "Codex", grok: "Grok",
      antigravity: "Antigravity", copilot: "Copilot", devin: "Devin",
      kilo: "Kilo Code"
    }
    var s = String(id || "?")
    return names[s] ? s + " (" + names[s] + ")" : s
  }

  function checkColor(ok) { return ok === true ? cGreen : ok === false ? cRed : cGrey }

  function setRows(list) {
    var out = []
    var agents = Array.isArray(list) ? list : []
    for (var i = 0; i < agents.length; i++) {
      var row = agents[i] || {}
      var checks = Array.isArray(row.checks) ? row.checks : []
      var failed = 0, unknown = 0
      for (var j = 0; j < checks.length; j++) {
        var ok = checks[j] ? checks[j].ok : "grey"
        if (ok === false) failed++
        else if (ok !== true) unknown++
      }
      var state = failed ? failed + " check" + (failed === 1 ? "" : "s") + " failed"
        : unknown ? unknown + " unknown" : "all checks pass"
      out.push({ kind: "agent", text: agentName(row.agent) + " — " + state, tone: failed ? "bad" : unknown ? "grey" : "ok" })
      for (var k = 0; k < checks.length; k++) {
        var c = checks[k] || {}
        out.push({
          kind: "check",
          name: String(c.name || "?"),
          ok: c.ok === true ? true : c.ok === false ? false : "grey",
          detail: String(c.detail || ""),
          fix: String(c.fix || "")
        })
      }
    }
    doctorCard.rows = agents
    doctorCard.flat = out
  }

  function run() {
    if (doctorRunner.running) return
    if (bin === "") { statusError = "No plugin folder set; the setup check can't run."; return }
    statusError = ""
    doctorRunner.command = ["node", bin, "doctor", "--json"]
    doctorRunner.running = true
  }

  // Child of this Item, never a direct child of KeyboardPanel.
  Process {
    id: doctorRunner
    command: []
    stdout: StdioCollector { id: doctorOut }
    stderr: StdioCollector { id: doctorErr }
    onExited: function(code) {
      if (code !== 0) {
        setRows([])
        statusError = String(doctorErr.text || "").trim() || ("Setup check didn't finish (exit " + code + ").")
        return
      }
      try {
        var parsed = JSON.parse(String(doctorOut.text || ""))
        if (!Array.isArray(parsed)) throw new Error("expected a list of agent rows")
        statusError = ""
        setRows(parsed)
      } catch (e) {
        setRows([])
        statusError = "Setup check returned unreadable output: " + String(e)
      }
    }
  }

  width: parent ? parent.width : implicitWidth
  implicitWidth: 320
  height: col.implicitHeight

  Column {
    id: col
    width: parent.width
    spacing: Style.space(6)

    Row {
      width: parent.width
      spacing: Style.space(8)

      Text {
        textFormat: Text.PlainText
        text: "Agent setup"
        color: doctorCard.fg
        font.family: doctorCard.fontFamily
        font.pixelSize: Style.font.bodySmall
        font.bold: true
        height: Style.font.bodySmall * 1.3
        verticalAlignment: Text.AlignVCenter
      }

      // The "Check setup" button, styled like MiniChip but self-contained so
      // the card works before a Panel hosts it (MiniChip needs root's colors).
      Rectangle {
        id: checkBtn
        width: checkLabel.implicitWidth + Style.space(12)
        height: checkLabel.implicitHeight + Style.space(6)
        radius: Style.cornerRadius
        color: btnArea.containsMouse ? doctorCard.cAmber : "transparent"
        border.width: 1
        border.color: doctorCard.cGrey
        opacity: doctorCard.busy ? 0.5 : 1

        Text {
          id: checkLabel
          anchors.centerIn: parent
          textFormat: Text.PlainText
          text: doctorCard.busy ? "Checking…" : "Check setup"
          color: doctorCard.fg
          font.family: doctorCard.fontFamily
          font.pixelSize: Style.font.caption
        }
        MouseArea {
          id: btnArea
          anchors.fill: parent
          hoverEnabled: true
          cursorShape: Qt.PointingHandCursor
          enabled: !doctorCard.busy
          onClicked: doctorCard.run()
        }
      }
    }

    // One calm line: the run's error, or that a check is in flight. Never blank
    // on failure — a broken doctor still says so.
    Text {
      visible: doctorCard.statusError !== "" || doctorCard.busy
      width: parent.width
      textFormat: Text.PlainText
      text: doctorCard.statusError !== "" ? doctorCard.statusError
        : "Checking agent setup…"
      color: doctorCard.statusError !== "" ? doctorCard.cRed : doctorCard.cGrey
      font.family: doctorCard.fontFamily
      font.pixelSize: Style.font.bodySmall
      wrapMode: Text.Wrap
    }

    Repeater {
      model: doctorCard.flat
      delegate: Column {
        required property var modelData
        width: col.width
        spacing: Style.space(2)

        Text {
          visible: modelData.kind === "agent"
          width: parent.width
          textFormat: Text.PlainText
          text: modelData.kind === "agent" ? modelData.text : ""
          color: modelData.tone === "bad" ? doctorCard.cRed
            : modelData.tone === "grey" ? doctorCard.cGrey : doctorCard.fg
          font.family: doctorCard.fontFamily
          font.pixelSize: Style.font.bodySmall
          font.bold: true
        }

        Row {
          visible: modelData.kind === "check"
          width: parent.width
          spacing: Style.space(6)

          Text {
            id: checkName
            width: Style.space(108)
            textFormat: Text.PlainText
            text: modelData.name
            color: doctorCard.checkColor(modelData.ok)
            font.family: doctorCard.fontFamily
            font.pixelSize: Style.font.bodySmall
            elide: Text.ElideRight
          }
          Text {
            width: parent.width - checkName.width - parent.spacing
            textFormat: Text.PlainText
            text: modelData.detail
            color: modelData.ok === false ? doctorCard.fg : doctorCard.cGrey
            font.family: doctorCard.fontFamily
            font.pixelSize: Style.font.bodySmall
            elide: Text.ElideRight
          }
        }

        Text {
          visible: modelData.kind === "check" && modelData.fix !== ""
          width: parent.width
          textFormat: Text.PlainText
          text: "    fix: " + modelData.fix
          color: doctorCard.cAmber
          font.family: doctorCard.fontFamily
          font.pixelSize: Style.font.bodySmall
          wrapMode: Text.Wrap
        }
      }
    }
  }
}
