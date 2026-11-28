import QtQuick
import qs.Commons
import qs.Ui

// A small button on Constance's board (reorder, edit, remove, start next). `on` marks a picked filter.
Rectangle {
  id: mc
  property var root
  property string label: ""
  property string tip: ""
  property bool on: false
  property bool strong: false   // filled in its tint: the one thing to press (a stuck job's Give it to Opus)
  property color tint: root.foreground
  signal clicked()
  width: mcLabel.implicitWidth + Style.space(12)
  height: mcLabel.implicitHeight + Style.space(6)
  radius: Style.cornerRadius
  color: mc.on ? root.soft(Color.accent, 0.22) : mc.strong ? root.soft(mc.tint, mcArea.containsMouse ? 0.34 : 0.22) : (mcArea.containsMouse ? root.soft(Color.accent, 0.1) : "transparent")
  border.width: 1
  border.color: mc.on ? root.soft(Color.accent, 0.8) : mc.strong ? mc.tint : root.soft(root.foreground, 0.3)
  Text {
    id: mcLabel
    anchors.centerIn: parent
    textFormat: Text.PlainText
    text: mc.label
    color: mc.on ? Color.accent : mc.tint
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
    font.bold: mc.strong
  }
  MouseArea { id: mcArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: mc.clicked() }
  PanelToolTip { visible: mcArea.containsMouse && mc.tip !== ""; text: mc.tip; fontFamily: root.fontFamily }
}
