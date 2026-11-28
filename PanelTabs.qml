import QtQuick
import qs.Commons
import qs.Ui
import "chip-meters.js" as ChipMeters
import "panel/widgets"

// The agent tabs row: a Flow of agent chips, each showing session/weekly meter
// tints, selection ring, default-agent dot, drag reorder and the reset
// celebration. Extracted from Panel.qml; `root` is the panel it lives in.
Flow {
  id: rootFlow

  // The Panel this tabs row belongs to (replaces the `root` id in Panel.qml).
  required property var root
  // Exposed so the panel can drive the chips (e.g. selectIndex wiring stays on root).
  property alias chipRepeater: chipRepeater

  visible: !root.subView
  width: parent.width
  spacing: Style.space(9)

  Repeater {
    id: chipRepeater
    model: root.agents

    Rectangle {
      id: chip
      required property var modelData
      required property int index
      readonly property bool selected: index === root.selectedIndex
      readonly property bool flashing: root.isFlashing(modelData)
      readonly property bool surprise: root.resetKindOf(modelData) === "surprise"
      readonly property real magnitude: root.magnitudeOf(modelData)
      readonly property color flashColor: surprise ? (root.lightPanel ? "#b8860b" : "#fbbc05") : root.green
      // True for the first 3 s after the collector flags a reset.
      readonly property bool celebrating: root.resetTimeOf(modelData) > 0 && root.flashNow - root.resetTimeOf(modelData) < (surprise ? 4800 : 3000)
      // Outer border = session meter, inner fill = weekly meter
      // (an agent with one meter uses it for both). Gray = no data.
      readonly property var meters: ChipMeters.chipMeters(modelData)
      readonly property color gray: Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.3)
      readonly property bool unsure: root.unsureReason(modelData) !== ""
      readonly property color sessionTint: flashing ? flashColor : (meters.session < 0 ? gray : root.tintFor(meters.session, unsure))
      readonly property color weeklyTint: flashing ? flashColor : (meters.weekly < 0 ? gray : root.tintFor(meters.weekly, unsure))
      width: tabLabel.implicitWidth + Style.space(22)
      height: tabLabel.implicitHeight + Style.space(14)
      radius: Style.cornerRadius
      color: "transparent"
      border.width: 1
      border.color: root.soft(sessionTint, selected ? 0.85 : 0.5)

      // The weekly meter fills the inside. The selected chip adds a
      // foreground ring around that fill, so selection never depends
      // on a color that might match the meter colors.
      Rectangle {
        anchors.fill: parent
        anchors.margins: Style.space(3)
        radius: Math.max(0, chip.radius - 1)
        color: Qt.rgba(chip.weeklyTint.r, chip.weeklyTint.g, chip.weeklyTint.b, chip.flashing ? 0.7 : (chip.selected ? 0.34 : 0.16))
        border.width: chip.selected ? 1 : 0
        border.color: root.soft(root.foreground, 0.7)
      }

      Text {
        id: tabLabel
        anchors.centerIn: parent
        textFormat: Text.PlainText
        text: modelData.name
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.bodySmall
        font.bold: parent.selected
      }
      // Default-agent marker: a small accent dot on the first chip when it is Omarchy's default.
      Rectangle {
        visible: chip.index === 0 && root.isDefaultAgent(chip.modelData)
        anchors.top: parent.top
        anchors.right: parent.right
        anchors.topMargin: -Style.space(3)
        anchors.rightMargin: -Style.space(3)
        width: Style.space(10)
        height: width
        radius: width / 2
        color: Color.accent
        border.width: 2
        border.color: root.panelBackground
        z: 4
      }
      // Drag a chip onto another to reorder; the order is saved. The chip follows the pointer
      // (a transform, so the Flow keeps its layout) and settles where it is dropped.
      transform: Translate { x: chipDrag.active ? chipDrag.activeTranslation.x : 0; y: chipDrag.active ? chipDrag.activeTranslation.y : 0 }
      z: chipDrag.active ? 10 : 0
      opacity: chipDrag.active ? 0.85 : 1
      DragHandler {
        id: chipDrag
        target: null
        cursorShape: Qt.ClosedHandCursor
        // activeTranslation is already back at 0 when `active` turns false, so keep the last value.
        property real lastDx: 0
        property real lastDy: 0
        onActiveTranslationChanged: if (active) { lastDx = activeTranslation.x; lastDy = activeTranslation.y }
        onActiveChanged: {
          if (active) { lastDx = 0; lastDy = 0; return }
          root.dropChip(chip.index, lastDx, lastDy)
        }
      }
      MouseArea {
        id: chipArea
        anchors.fill: parent
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor
        onClicked: root.selectIndex(index)
      }
      PanelToolTip {
        visible: chipArea.containsMouse && chip.index === 0 && root.isDefaultAgent(chip.modelData)
        text: "Default agent: the shortcut and right-click start " + chip.modelData.name
        fontFamily: root.fontFamily
      }

      // Reset celebration: a ~3 s burst of confetti and sparkles that
      // starts when the collector flags this agent (resetAt) and
      // plays once. Turn it off in the gear settings.
      Item {
        id: confetti
        anchors.centerIn: parent
        width: 1
        height: 1
        z: 5
        readonly property bool active: root.resetAnimation && chip.celebrating
        property real t: 0
        visible: t > 0 && t < 1
        onActiveChanged: if (active) { t = 0; confettiAnim.restart() }
        NumberAnimation { id: confettiAnim; target: confetti; property: "t"; from: 0; to: 1; duration: chip.surprise ? 4800 : 3000 }

        // Surprise only: two expanding gold shockwave rings.
        Repeater {
          model: chip.surprise ? 2 : 0
          Rectangle {
            required property int index
            readonly property real tt: Math.max(0, Math.min(1, (confetti.t - index * 0.16) / 0.5))
            anchors.centerIn: parent
            width: Style.space(18) + tt * Style.space(270)
            height: width
            radius: width / 2
            color: "transparent"
            border.width: Math.max(1, Style.space(4) * (1 - tt))
            border.color: root.gold
            opacity: tt > 0 && tt < 1 ? (1 - tt) * 0.9 : 0
          }
        }

        Repeater {
          model: Math.round((chip.surprise ? 80 : 28) * chip.magnitude)
          Item {
            required property int index
            readonly property real ang: index * 2.399963 // golden angle spreads them evenly
            readonly property real speed: (Style.space(60) + ((index * 37) % 70) * Style.space(1)) * (chip.surprise ? 1.8 : 1) * (1 + (chip.magnitude - 1) * 0.8)
            readonly property real e: 1 - Math.pow(1 - confetti.t, 2)
            readonly property bool sparkle: index % 4 === 0
            x: Math.cos(ang) * speed * e
            y: Math.sin(ang) * speed * e * 0.8 + Style.space(70) * confetti.t * confetti.t
            rotation: index * 41 + confetti.t * 360 * (index % 2 ? 1 : -1)
            opacity: confetti.t < 0.6 ? 1 : Math.max(0, (1 - confetti.t) / 0.4)
            Rectangle {
              visible: !parent.sparkle
              anchors.centerIn: parent
              width: Style.space(5 + index % 3)
              height: Style.space(8 + index % 4)
              radius: 1
              color: (chip.surprise ? root.surpriseConfetti : root.scheduledConfetti)[index % (chip.surprise ? 10 : 6)]
            }
            Text {
              visible: parent.sparkle
              anchors.centerIn: parent
              textFormat: Text.PlainText
              text: "\u2726"
              color: (chip.surprise ? root.surpriseSparkles : root.scheduledSparkles)[index % 3]
              font.pixelSize: Style.font.title
            }
          }
        }
      }
    }
  }
}
