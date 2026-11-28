import QtQuick
import qs.Commons
import qs.Ui

// A small "Copy" chip: copies `text` (or runs onCopy) and says "Copied" for a moment.
Rectangle {
  id: chip
  property var root
  property string label: "Copy"
  property string tip: "Copy this entry"
  signal copy()
  property bool done: false
  width: chipLabel.implicitWidth + Style.space(14)
  height: chipLabel.implicitHeight + Style.space(6)
  radius: Style.cornerRadius
  color: chipArea.containsMouse ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.1) : "transparent"
  border.width: 1
  border.color: root.soft(root.foreground, 0.3)
  Text {
    id: chipLabel
    anchors.centerIn: parent
    textFormat: Text.PlainText
    text: chip.done ? "Copied" : chip.label
    color: chip.done ? root.green : root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
  }
  Timer { id: chipReset; interval: 1500; onTriggered: chip.done = false }
  MouseArea { id: chipArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: { chip.copy(); chip.done = true; chipReset.restart() } }
  PanelToolTip { visible: chipArea.containsMouse; text: chip.tip; fontFamily: root.fontFamily }
}
