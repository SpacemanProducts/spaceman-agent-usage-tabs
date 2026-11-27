import QtQuick
import QtQuick.Controls
import Quickshell
import qs.Commons
import qs.Ui

// Welcome view: the first-run screen, three tips and a dismiss button.
// Extracted from Panel.qml so it can be reviewed and reused on its own.
Column {
  id: welcomeView

  // Whether the view is showing; the parent binds this (replaces root.welcomeOpen).
  property bool open: false
  // Theme colors from the panel: foreground/dim text and the UI font.
  property color foreground: "white"
  property color dim: foreground
  property string fontFamily: ""
  // Emitted when the "Got it" button is clicked (replaces root.dismissWelcome()).
  signal dismissed()

  function soft(c, a) { return Qt.rgba(c.r, c.g, c.b, a) }

  visible: open
  width: parent.width
  spacing: Style.space(14)
  Column {
    width: parent.width
    spacing: Style.space(6)
    Text {
      textFormat: Text.PlainText
      text: "Cook Meter watches your AI coding agents so you know exactly when you can go cook."
      color: welcomeView.foreground
      font.family: welcomeView.fontFamily
      font.pixelSize: Style.font.body
      wrapMode: Text.WordWrap
      width: parent.width
    }
    Text {
      textFormat: Text.PlainText
      text: "Three things worth knowing:"
      color: welcomeView.dim
      font.family: welcomeView.fontFamily
      font.pixelSize: Style.font.bodySmall
    }
  }
  Repeater {
    model: [
      { n: "1", t: "One glance is enough — the bar number and each tab's chip colors are the session and weekly meters: green under 60%, amber to 85%, red above. A reset plays a cha-ching and flashes the chip." },
      { n: "2", t: "Click any tab for its limits, models and tokens by day. Drag chips to reorder; the gear holds the switches, and CS / C run Claude Squad and Constance." },
      { n: "3", t: "Only installed agents get a tab, and only plan limits, usage and resets are shown — never credit balances or spend. Logins are read-only; nothing is sent anywhere but each vendor's own endpoint." }
    ]
    delegate: Rectangle {
      required property var modelData
      width: parent.width
      height: welcomeTipText.implicitHeight + Style.space(20)
      radius: Style.cornerRadius
      color: Qt.rgba(welcomeView.foreground.r, welcomeView.foreground.g, welcomeView.foreground.b, 0.05)
      Row {
        anchors.fill: parent
        anchors.margins: Style.space(10)
        spacing: Style.space(10)
        Rectangle {
          width: Style.space(22); height: width; radius: width / 2
          color: Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.2)
          border.width: 1; border.color: welcomeView.soft(Color.accent, 0.6)
          Text {
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: modelData.n
            color: Color.accent
            font.family: welcomeView.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }
        }
        Text {
          id: welcomeTipText
          width: parent.width - Style.space(52)
          textFormat: Text.PlainText
          text: modelData.t
          color: welcomeView.foreground
          font.family: welcomeView.fontFamily
          font.pixelSize: Style.font.bodySmall
          wrapMode: Text.WordWrap
          anchors.verticalCenter: parent.verticalCenter
        }
      }
    }
  }
  Rectangle {
    width: parent.width
    height: welcomeGoLabel.implicitHeight + Style.space(20)
    radius: Style.cornerRadius
    color: welcomeGoArea.containsMouse ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.3) : Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.18)
    border.width: 1
    border.color: welcomeView.soft(Color.accent, 0.9)
    Text {
      id: welcomeGoLabel
      anchors.centerIn: parent
      textFormat: Text.PlainText
      text: "Got it"
      color: Color.accent
      font.family: welcomeView.fontFamily
      font.pixelSize: Style.font.body
      font.bold: true
    }
    MouseArea { id: welcomeGoArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: welcomeView.dismissed() }
  }
}
