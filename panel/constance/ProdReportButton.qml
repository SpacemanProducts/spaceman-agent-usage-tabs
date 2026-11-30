import QtQuick
import QtQuick.Controls
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Ui

// "Copy productivity report" chip for the Constance view: runs
// `node <plugin>/bin/constance.mjs prodreport` and copies stdout (first 60
// lines) to the clipboard with wl-copy — the same path Panel.qml's copyText
// uses — then shows "Copied" for two seconds.
Rectangle {
  id: root

  // Her state dir (Panel.qml's constanceDir); declared for the caller, the
  // command resolves the same dir on its own.
  property string stateDir: ""
  // Extra environment for the prodreport Process (Panel.qml passes
  // root.constanceInstanceEnv()); {} keeps the default instance behaviour.
  property var instanceEnv: ({})
  // Emitted once the report text is on the clipboard.
  signal copyRequested()

  // Theme colors from the panel: foreground/dim text and the UI font.
  property color foreground: "white"
  property color dim: foreground
  property string fontFamily: ""

  readonly property string pluginDir: String(Qt.resolvedUrl("../..")).replace(/^file:\/\//, "").replace(/\/$/, "")
  property bool copied: false
  // First stderr line (or "Report failed (exit N)") when prodreport exits
  // non-zero; shown as a small line under the chip, cleared on the next click.
  property string error: ""

  function soft(c, a) { return Qt.rgba(c.r, c.g, c.b, a) }

  implicitWidth: copyLabel.implicitWidth + Style.space(28)
  implicitHeight: copyLabel.implicitHeight + Style.space(16)
  width: implicitWidth
  height: implicitHeight
  radius: Style.cornerRadius
  color: copyArea.containsMouse ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.3) : Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.18)
  border.width: 1
  border.color: root.soft(Color.accent, 0.9)
  opacity: prodReport.running ? 0.6 : 1.0

  Text {
    id: copyLabel
    anchors.centerIn: parent
    textFormat: Text.PlainText
    text: root.copied ? "Copied" : (prodReport.running ? "Copying…" : "Copy productivity report")
    color: Color.accent
    font.family: root.fontFamily
    font.pixelSize: Style.font.body
    font.bold: true
  }
  MouseArea {
    id: copyArea
    anchors.fill: parent
    hoverEnabled: true
    cursorShape: Qt.PointingHandCursor
    onClicked: if (!prodReport.running) { root.error = ""; prodReport.running = true }
  }

  Process {
    id: prodReport
    command: ["node", root.pluginDir + "/bin/constance.mjs", "prodreport"]
    environment: root.instanceEnv
    stdout: StdioCollector { id: prodReportOut }
    stderr: StdioCollector { id: prodReportErr }
    onExited: function(code) {
      if (code !== 0) {
        var first = ""
        var errLines = String(prodReportErr.text || "").split("\n")
        for (var i = 0; i < errLines.length; i++) {
          var line = errLines[i].trim()
          if (line !== "") { first = line; break }
        }
        root.error = first !== "" ? first : ("Report failed (exit " + code + ")")
        return
      }
      root.error = ""
      var out = String(prodReportOut.text || "")
      var lines = out.split("\n")
      if (lines.length > 60) out = lines.slice(0, 60).join("\n")
      out = out.replace(/\s+$/, "")
      Quickshell.execDetached(["wl-copy", "--", out])
      root.copied = true
      copiedTimer.restart()
      root.copyRequested()
    }
  }
  Text {
    id: errorLabel
    visible: root.error !== ""
    anchors.top: parent.bottom
    anchors.topMargin: Style.space(4)
    anchors.horizontalCenter: parent.horizontalCenter
    textFormat: Text.PlainText
    text: root.error
    color: root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
  }
  Timer {
    id: copiedTimer
    interval: 2000
    onTriggered: root.copied = false
  }
}
