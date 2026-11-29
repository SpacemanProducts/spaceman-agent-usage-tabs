import QtQuick
import QtQuick.Controls
import qs.Commons
import qs.Ui
import "panel/widgets"

// The panel's sub-views: the header row (title + add/default/Constance/Week/Settings
// buttons), the handoff-note card, the add-account picker, the agent-here view and
// the Claude Squad view. Extracted verbatim from Panel.qml; `root` is the Panel,
// passed in by the wiring (every root.* reference below reaches it). folderBrowser
// and nameAsker are Panel.qml's zenity Process ids, passed through for FolderPicker
// (panel/widgets), which can't see Panel.qml's ids from its own file.
Column {
  spacing: Style.space(12)
  width: parent.width

  property var root
  // Children take these under other names: `root: root` on a child names the child's own property.
  readonly property var panelRoot: root
  readonly property var panelBrowser: folderBrowser
  readonly property var panelNameAsker: nameAsker
  property var folderBrowser
  property var nameAsker

  component HeaderButton: Rectangle {
    id: hb
    property string glyph: ""
    property string tip: ""
    property bool bold: false
    property bool lit: false     // something is running behind it (Constance on a goal): the glyph shows in the accent
    property bool wide: false    // a word-length label ("Week") instead of a one/two-letter glyph
    property bool stripes: false // the Constance button: the usage gradient as six flat horizontal stripes
    signal clicked()
    implicitWidth: wide ? Style.space(58) : Style.space(34)
    implicitHeight: Style.space(34)
    radius: Style.cornerRadius
    color: hb.stripes ? "transparent" : Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, hbArea.containsMouse ? 0.12 : 0.05)
    border.width: hb.stripes ? (hbArea.containsMouse || hb.lit ? 2 : 1) : (hbArea.containsMouse ? Math.max(1, Style.hoverBorderWidth) : 0)
    border.color: hb.stripes ? (hb.lit || hbArea.containsMouse ? root.soft(Color.accent, 0.9) : Qt.rgba(0, 0, 0, 0.45)) : root.soft(Color.accent, 0.8)
    Rectangle {
      visible: hb.stripes
      anchors.fill: parent
      radius: hb.radius
      clip: true
      color: "transparent"
      Repeater {
        model: 6
        Rectangle {
          x: 0
          y: index * parent.height / 6
          width: parent.width
          height: parent.height / 6
          color: root.meterColor(index / 5)
        }
      }
    }
    Text {
      anchors.centerIn: parent
      textFormat: Text.PlainText
      text: hb.glyph
      color: hb.stripes ? "#ffffff" : (hbArea.containsMouse || hb.lit ? Color.accent : root.dim)
      style: hb.stripes ? Text.Outline : Text.Normal
      styleColor: Qt.rgba(0, 0, 0, 0.65)
      font.family: root.fontFamily
      font.pixelSize: Style.font.heading
      font.bold: hb.bold
    }
    MouseArea {
      id: hbArea
      anchors.fill: parent
      hoverEnabled: true
      cursorShape: Qt.PointingHandCursor
      onClicked: hb.clicked()
    }
    PanelToolTip { visible: hbArea.containsMouse; text: hb.tip; fontFamily: root.fontFamily }
  }

  // ---------------- Panel header, above the tabs: the title on the left and the
  // add-subscription, default-agent and settings buttons on the right (like the stock hero corner).
  Item {
    id: topHeader
    width: parent.width
    height: Style.space(34)
    // A sub-view (Claude Squad, or add an account): a back button and the title, instead of the usual title and buttons.
    Row {
      visible: root.subView
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.space(10)
      HeaderButton { glyph: "\u2190"; tip: "Back"; onClicked: root.leaveSubView() }
      Text {
        anchors.verticalCenter: parent.verticalCenter
        textFormat: Text.PlainText
        text: root.welcomeOpen ? "Welcome" : (root.addOpen ? "Add an account" : (root.settingsOpen ? "Settings" : (root.weeklyOpen ? "This week" : (root.agentHereOpen ? "Start " + root.defaultAgentName : (root.constanceOpen ? "Constance" : "Claude Squad")))))
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.title
        font.bold: true
      }
    }
    Column {
      visible: !root.subView
      anchors.verticalCenter: parent.verticalCenter
      spacing: 0
      Text {
        textFormat: Text.PlainText
        text: "Cook Meter"
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.title
        font.bold: true
      }
      Text {
        textFormat: Text.PlainText
        text: "Agents"
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
      }
    }
    Row {
      visible: !root.subView
      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.space(6)
      HeaderButton { glyph: "\u{f0415}"; tip: "Add a subscription"; onClicked: root.toggleAdd() }
      HeaderButton { glyph: "\u{f07b7}"; tip: "Start the default agent in a folder"; onClicked: root.toggleAgentHere() }
      HeaderButton { glyph: "CS"; tip: "Claude Squad"; onClicked: root.toggleSquad() }
      HeaderButton { glyph: "C"; bold: true; stripes: true; tip: root.constanceActive ? "Constance (working)" : "Constance: give her a goal"; lit: root.constanceActive; onClicked: root.toggleConstance() }
      HeaderButton { wide: true; glyph: "Week"; tip: "This week's usage across all agents"; onClicked: root.toggleWeekly() }
      Rectangle {
      id: gearButton
      width: Style.space(34)
      height: Style.space(34)
      radius: Style.cornerRadius
      color: root.settingsOpen ? root.track : "transparent"
      border.width: root.settingsOpen ? 1 : 0
      border.color: root.foreground
      Text {
        anchors.centerIn: parent
        textFormat: Text.PlainText
        text: "\uf013"
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.title
      }
      MouseArea {
        id: gearHover
        anchors.fill: parent
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor
        onClicked: root.openSettings()
      }
      PanelToolTip { visible: gearHover.containsMouse; text: "Settings"; fontFamily: root.fontFamily }
    }
    }
  }

  // ---------------- Handoff note question: asked once, the first time a session nears its limit. Nothing has been written.
  Rectangle {
    id: handoffCard
    visible: root.handoffUndecided && root.handoffPending !== null && !root.subView
    width: parent.width
    height: visible ? handoffCol.implicitHeight + Style.space(24) : 0
    radius: Style.cornerRadius
    color: Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.06)
    border.width: 1
    border.color: root.soft(Color.accent, 0.5)
    Column {
      id: handoffCol
      anchors.left: parent.left
      anchors.right: parent.right
      anchors.top: parent.top
      anchors.margins: Style.space(12)
      spacing: Style.space(8)
      Text {
        width: parent.width
        textFormat: Text.PlainText
        text: "Write a handoff note?"
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
        font.bold: true
      }
      Text {
        width: parent.width
        textFormat: Text.PlainText
        wrapMode: Text.WordWrap
        text: (root.handoffPending ? root.handoffPending.trigger.agent : "An agent") + " is near its session limit. Cook Meter can write handoff/HANDOFF.md in "
          + (root.handoffPending ? root.shortPath(root.handoffPending.repo) : "your repo") + " (what you were working on, from git and CLAUDE.md) and add a line to AGENTS.md telling agents to read it. Nothing is written until you allow it."
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
      }
      Row {
        spacing: Style.space(8)
        Repeater {
          model: [{ t: "Allow", a: "allow", main: true }, { t: "Not now", a: "dismiss", main: false }, { t: "Never", a: "never", main: false }]
          Rectangle {
            id: hbtn
            required property var modelData
            width: hbtnLabel.implicitWidth + Style.space(24)
            height: hbtnLabel.implicitHeight + Style.space(12)
            radius: Style.cornerRadius
            color: modelData.main ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, hbtnArea.containsMouse ? 0.3 : 0.18)
                                  : (hbtnArea.containsMouse ? Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.1) : "transparent")
            border.width: modelData.main ? 0 : 1
            border.color: root.soft(root.foreground, 0.3)
            Text {
              id: hbtnLabel
              anchors.centerIn: parent
              textFormat: Text.PlainText
              text: hbtn.modelData.t
              color: hbtn.modelData.main ? Color.accent : root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.bodySmall
              font.bold: hbtn.modelData.main
            }
            MouseArea { id: hbtnArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: root.answerHandoff(hbtn.modelData.a) }
          }
        }
      }
    }
  }

  // ---------------- Add-a-subscription picker (opened by the + button above): choose which agent to add an account for.
  Column {
    visible: root.addOpen
    width: parent.width
    spacing: Style.space(8)
    Text {
      textFormat: Text.PlainText
      text: "Add an account for:"
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
    Flow {
      width: parent.width
      spacing: Style.space(6)
      Repeater {
        model: root.addProviders
        Rectangle {
          id: addPick
          required property var modelData
          width: addPickLabel.implicitWidth + Style.space(22)
          height: addPickLabel.implicitHeight + Style.space(14)
          radius: Style.cornerRadius
          color: addPickArea.containsMouse ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.16) : Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.06)
          Text {
            id: addPickLabel
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: addPick.modelData.name
            color: addPickArea.containsMouse ? Color.accent : root.foreground
            font.family: root.fontFamily
            font.pixelSize: Style.font.bodySmall
          }
          MouseArea { id: addPickArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: root.addSubscription(addPick.modelData.id) }
        }
      }
    }
    Text {
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: "Adds another login for one of these agents. You'll be asked to name it."
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
  }

  // ---------------- Agent view (the >_ header button): pick the folder, then Start runs the default agent there.
  Column {
    id: agentHereView
    visible: root.agentHereOpen
    width: parent.width
    spacing: Style.space(14)
    FolderPicker { width: parent.width; forSquad: false; root: panelRoot; folderBrowser: panelBrowser; nameAsker: panelNameAsker }
    Rectangle {
      id: startTile
      readonly property bool ready: root.agentHereReady
      width: startLabel.implicitWidth + Style.space(28)
      height: startLabel.implicitHeight + Style.space(14)
      radius: Style.cornerRadius
      opacity: ready ? 1 : 0.4
      color: startArea.containsMouse && ready ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.3) : Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.15)
      Column {
        anchors.centerIn: parent
        spacing: 0
        Text {
          id: startLabel
          textFormat: Text.PlainText
          text: (root.agentHereStarting ? "Starting " : "Start ") + root.defaultAgentName
          color: Color.accent
          font.family: root.fontFamily
          font.pixelSize: Style.font.bodySmall
          font.bold: true
        }
        Text {
          visible: root.skipPermissions
          textFormat: Text.PlainText
          text: "no prompts"
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
      }
      MouseArea { id: startArea; anchors.fill: parent; enabled: startTile.ready; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: root.launchAgentHere() }
      PanelToolTip { visible: startArea.containsMouse; text: "Opens the default agent in a tiled terminal in this folder"; fontFamily: root.fontFamily }
    }
    Text {
      visible: root.agentHereStarting || root.agentHereError !== ""
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: root.agentHereStarting ? "Opening the terminal..." : root.agentHereError
      color: root.agentHereStarting ? root.dim : root.red
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
  }

  // ---------------- Claude Squad view (the CS header button): replaces the panel contents with just the Squad
  // options: pick the agents, pick the folder, Run. The Back button in the header returns to the normal view.
  Column {
    id: squadView
    visible: root.squadOpen
    width: parent.width
    spacing: Style.space(14)

// cs isn't installed: say so, with a one-click install (it runs in a terminal so you see it).
Row {
  visible: root.squadHasCs === "no"
  width: parent.width
  spacing: Style.space(10)
  Text {
    anchors.verticalCenter: parent.verticalCenter
    width: parent.width - installTile.width - Style.space(10)
    textFormat: Text.PlainText
    wrapMode: Text.WordWrap
    text: "Squad needs Claude Squad (cs), plus tmux and git."
    color: root.dim
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
  }
  Rectangle {
    id: installTile
    width: installLabel.implicitWidth + Style.space(22)
    height: installLabel.implicitHeight + Style.space(14)
    radius: Style.cornerRadius
    color: installArea.containsMouse ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.14) : Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.05)
    Text {
      id: installLabel
      anchors.centerIn: parent
      textFormat: Text.PlainText
      text: "Install Claude Squad"
      color: installArea.containsMouse ? Color.accent : root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.bodySmall
      font.bold: true
    }
    MouseArea { id: installArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: root.installSquad() }
    PanelToolTip { visible: installArea.containsMouse; text: "Opens a terminal and runs the Claude Squad install script"; fontFamily: root.fontFamily }
  }
}

    Column {
      visible: root.squadHasCs === "yes"
      width: parent.width
      spacing: Style.space(14)

      PanelSectionHeader { width: parent.width; text: "AGENTS" }
    Flow {
      width: parent.width
      spacing: Style.space(6)
      Repeater {
        model: root.allOrdered.filter(function(a) { return a.installed !== false && !!a.cli })
        Rectangle {
          id: pick
          required property var modelData
          readonly property bool on: !!root.squadPicked[modelData.id]
          width: pickLabel.implicitWidth + Style.space(22)
          height: pickLabel.implicitHeight + Style.space(14)
          radius: Style.cornerRadius
          color: on ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.22)
                    : (pickArea.containsMouse ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.1) : Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.05))
          border.width: on ? 1 : 0
          border.color: Color.accent
          Text {
            id: pickLabel
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: (pick.on ? "\u2713 " : "") + pick.modelData.name
            color: pick.on ? Color.accent : root.foreground
            font.family: root.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.bold: pick.on
          }
          MouseArea { id: pickArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: root.toggleSquadAgent(pick.modelData.id) }
        }
      }
    }

      FolderPicker { width: parent.width; root: panelRoot; folderBrowser: panelBrowser; nameAsker: panelNameAsker }

    Rectangle {
      id: runTile
      readonly property bool ready: root.squadReady
      width: runLabel.implicitWidth + Style.space(28)
      height: runLabel.implicitHeight + Style.space(14)
      radius: Style.cornerRadius
      opacity: ready ? 1 : 0.4
      color: runArea.containsMouse && ready ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.3) : Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.15)
      Text {
        id: runLabel
        anchors.centerIn: parent
        textFormat: Text.PlainText
        text: "Run" + (root.squadClis.length > 0 ? " " + root.squadClis.length + (root.squadClis.length === 1 ? " agent" : " agents") : "")
        color: Color.accent
        font.family: root.fontFamily
        font.pixelSize: Style.font.bodySmall
        font.bold: true
      }
      MouseArea { id: runArea; anchors.fill: parent; enabled: runTile.ready; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: root.launchSquad() }
      PanelToolTip { visible: runArea.containsMouse; text: "Opens one Claude Squad window in a git repo folder, with a session started for each agent"; fontFamily: root.fontFamily }
    }
    Text {
      visible: root.squadStarting || root.squadError !== ""
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: root.squadStarting ? "Opening the terminal..." : root.squadError
      color: root.squadStarting ? root.dim : root.red
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
    }
  }
}
