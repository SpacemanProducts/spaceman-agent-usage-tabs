import QtQuick
import QtQuick.Controls
import Quickshell
import qs.Commons
import qs.Ui

// Constance instance switcher: ‹ Constance A · folder › (+ B). One click (or the
// left/right keys, which call prev()/next()) moves between her instances;
// `moved` carries the new index so the panel can switch what it shows.
// When `canAdd` and `addLabel` are set, a trailing button emits `addClicked()`.
Item {
  id: switcher

  property var ids: ["A", "B", "C"]
  property int index: 0
  property string folder: ""
  property bool canAdd: false
  property string addLabel: ""
  // Theme colors from the panel: foreground/dim text and the UI font.
  property color foreground: "white"
  property color dim: foreground
  property string fontFamily: ""
  property var meterColor: null
  signal moved(int index)
  signal addClicked()

  function soft(c, a) { return Qt.rgba(c.r, c.g, c.b, a) }
  function count() { return (ids && ids.length) ? ids.length : 0 }
  function at(i) {
    var n = count()
    if (!n) return ""
    return String(ids[Math.max(0, Math.min(i, n - 1))])
  }
  function folderName() {
    var f = String(folder || "").replace(/\/+$/, "")
    var parts = f.split("/")
    return parts.length ? parts[parts.length - 1] : ""
  }
  function suffix() {
    var t = at(index) !== "" ? " " + at(index) : ""
    var f = folderName()
    return t + (f !== "" ? " · " + f : "")
  }
  function label() {
    return "Constance" + suffix()
  }
  function step(d) {
    var n = count()
    if (!n) return
    var j = index + d
    if (j < 0) j = n - 1
    if (j >= n) j = 0
    index = j
    moved(j)
  }
  function prev() { step(-1) }
  function next() { step(1) }

  implicitWidth: switcherRow.implicitWidth
  implicitHeight: switcherRow.implicitHeight

  component ArrowButton: Rectangle {
    id: arrow
    property string glyph: ""
    signal clicked()
    width: arrowLabel.implicitWidth + Style.space(12)
    height: arrowLabel.implicitHeight + Style.space(6)
    radius: Style.cornerRadius
    color: arrowArea.containsMouse ? switcher.soft(switcher.foreground, 0.1) : "transparent"
    border.width: 1
    border.color: switcher.soft(switcher.foreground, 0.3)
    Text {
      id: arrowLabel
      anchors.centerIn: parent
      textFormat: Text.PlainText
      text: arrow.glyph
      color: arrowArea.containsMouse ? Color.accent : switcher.dim
      font.family: switcher.fontFamily
      font.pixelSize: Style.font.bodySmall
    }
    MouseArea { id: arrowArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: arrow.clicked() }
  }

  Row {
    id: switcherRow
    spacing: Style.space(6)
    ArrowButton { glyph: "‹"; onClicked: switcher.prev() }
    Row {
      spacing: 0
      anchors.verticalCenter: parent.verticalCenter
      Repeater {
        model: [
          { ch: "C", t: 0/8 },
          { ch: "o", t: 1/8 },
          { ch: "n", t: 2/8 },
          { ch: "s", t: 3/8 },
          { ch: "t", t: 4/8 },
          { ch: "a", t: 5/8 },
          { ch: "n", t: 6/8 },
          { ch: "c", t: 7/8 },
          { ch: "e", t: 8/8 }
        ]
        Text {
          required property var modelData
          textFormat: Text.PlainText
          text: modelData.ch
          color: switcher.meterColor ? switcher.meterColor(modelData.t) : switcher.foreground
          font.family: switcher.fontFamily
          font.pixelSize: Style.font.bodySmall
          font.bold: true
        }
      }
      Text {
        textFormat: Text.PlainText
        text: switcher.suffix()
        color: switcher.foreground
        font.family: switcher.fontFamily
        font.pixelSize: Style.font.bodySmall
        font.bold: true
      }
    }
    ArrowButton { glyph: "›"; onClicked: switcher.next() }
    ArrowButton { glyph: switcher.addLabel; visible: switcher.canAdd && switcher.addLabel !== ""; onClicked: switcher.addClicked() }
  }
}
