import QtQuick
import qs.Commons
import qs.Ui

Column {
    id: fp
    property var root
    property var folderBrowser
    property var nameAsker
    property bool forSquad: true
    // Constance's folder row: only the picked folder stands out (green border, check and name);
    // every other chip stays plain, pins included.
    property bool plainOthers: false
    readonly property real folderGridSpacing: Style.space(8)
    readonly property real folderChipWidth: Math.max(0, Math.floor((width - folderGridSpacing) / 2))
    readonly property real folderNameRowHeight: Style.font.bodySmall * 1.25 + Style.space(12)
    readonly property real folderChipHeight: Style.font.bodySmall * 1.25 + Style.font.caption * 2.5 + Style.space(14)
    spacing: Style.space(14)
    PanelSectionHeader { width: parent.width; text: "FOLDER" }
    Flow {
      width: parent.width
      spacing: fp.forSquad ? Style.space(6) : fp.folderGridSpacing
      Rectangle {
        id: homeChip
        visible: !fp.forSquad
        readonly property bool on: root.squadRepo === root.home && root.squadNewName === ""
        width: fp.folderChipWidth
        height: fp.folderNameRowHeight
        radius: Style.cornerRadius
        color: homeArea.containsMouse ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.08)
                                      : Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.04)
        border.width: 1
        border.color: on ? root.soft(Color.accent, 0.5) : root.soft(root.foreground, 0.3)
        Text {
          id: homeLabel
          anchors.left: parent.left
          anchors.leftMargin: Style.space(10)
          anchors.verticalCenter: parent.verticalCenter
          textFormat: Text.PlainText
          text: "No project"
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.bodySmall
        }
        MouseArea { id: homeArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: { root.squadRepo = root.home; root.squadNewName = "" } }
        PanelToolTip { visible: homeArea.containsMouse; text: "Start in your home folder (~), without a project folder"; fontFamily: root.fontFamily }
      }
      Repeater {
        model: fp.forSquad ? root.squadRepos : root.startFolderRepos()
        Rectangle {
          id: repoChip
          required property string modelData
          readonly property var usageItems: root.folderUsageEntries(modelData)
          readonly property bool on: root.squadRepo === modelData
          readonly property bool pinned: root.folderIsPinned(modelData)
          width: fp.forSquad ? repoLabel.implicitWidth + Style.space(22) : fp.folderChipWidth
          height: fp.forSquad ? repoContent.implicitHeight + Style.space(14) : fp.folderChipHeight
          radius: Style.cornerRadius
          color: fp.forSquad
            ? (fp.plainOthers
                ? (on ? Qt.rgba(root.green.r, root.green.g, root.green.b, 0.14)
                      : repoArea.containsMouse ? Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.07)
                      : Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.04))
                : (on ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.22)
                      : pinned ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.12)
                      : (repoArea.containsMouse ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.1) : Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.06))))
            : (repoHover.hovered ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.08) : Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.05))
          border.width: fp.forSquad ? (fp.plainOthers ? (on ? 2 : 1) : (pinned ? 2 : (on ? 1 : 0))) : (on ? 1 : 0)
          border.color: fp.forSquad ? (fp.plainOthers ? (on ? root.green : root.soft(root.foreground, 0.3)) : (on || pinned ? Color.accent : root.soft(root.foreground, 0.3))) : root.soft(Color.accent, 0.5)
          Column {
            id: repoContent
            anchors.centerIn: parent
            width: parent.width - Style.space(12)
            spacing: Style.space(4)
            Text {
              id: repoLabel
              width: parent.width - (!fp.forSquad && repoHover.hovered ? Style.space(40) : (!fp.forSquad && repoChip.pinned ? Style.space(22) : 0))
              horizontalAlignment: fp.forSquad ? Text.AlignHCenter : Text.AlignLeft
              textFormat: Text.PlainText
              text: fp.forSquad ? ((repoChip.on ? "\u2713 " : "") + root.shortPath(repoChip.modelData)) : root.folderName(repoChip.modelData)
              color: fp.forSquad && repoChip.on ? (fp.plainOthers ? root.green : Color.accent) : root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.bodySmall
              font.bold: fp.forSquad && repoChip.on
              fontSizeMode: fp.forSquad ? Text.FixedSize : Text.HorizontalFit
              minimumPixelSize: fp.forSquad ? Style.font.bodySmall : Style.font.caption * 0.75
              wrapMode: fp.forSquad ? Text.WordWrap : Text.NoWrap
              maximumLineCount: fp.forSquad ? 0 : 1
              elide: fp.forSquad ? Text.ElideRight : Text.ElideNone
            }
            FolderUsageLine { width: parent.width; entries: repoChip.usageItems; active: !fp.forSquad }
          }
          HoverHandler { id: repoHover }
          MouseArea { id: repoArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: { root.squadRepo = repoChip.modelData; root.squadNewName = "" } }
          Row {
            id: repoControls
            anchors.top: parent.top
            anchors.right: parent.right
            anchors.margins: Style.space(4)
            spacing: Style.space(2)
            visible: !fp.forSquad && (repoHover.hovered || repoChip.pinned)
            FolderActionButton {
              id: repoPinAction
              glyph: repoChip.pinned ? "󰐃" : "󰤱"
              tip: repoChip.pinned ? root.pluginText("picker.unpin") : root.pluginText("picker.pin")
              emphasized: false
              available: root.folderPreferencesReady && !root.folderPreferenceBusy
              onTriggered: root.toggleFolderPin(repoChip.modelData)
            }
            FolderActionButton {
              id: repoHideAction
              glyph: "󰛑"
              tip: root.pluginText("picker.hide")
              available: root.folderPreferencesReady && !root.folderPreferenceBusy
              onTriggered: root.hideFolder(repoChip.modelData)
              visible: repoHover.hovered
            }
          }
          PanelToolTip {
            visible: repoHover.hovered && !repoPinAction.hovered && !repoHideAction.hovered
            text: root.safeTooltipText(repoChip.modelData)
            fontFamily: root.fontFamily
          }
        }
      }
      // A new project: asks for a name in a small dialog; it is made in ~/Projects with git set up.
      Rectangle {
        id: newChip
        visible: root.squadZenity
        readonly property bool on: root.squadNewName !== ""
        width: newLabel.implicitWidth + Style.space(22)
        height: newLabel.implicitHeight + Style.space(14)
        radius: Style.cornerRadius
        color: on ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.22) : (newArea.containsMouse ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.1) : "transparent")
        border.width: 1
        border.color: on ? Color.accent : root.soft(root.foreground, 0.3)
        Text {
          id: newLabel
          anchors.centerIn: parent
          textFormat: Text.PlainText
          text: newChip.on ? "\u2713 New: " + root.squadNewName : "+ New project"
          color: newChip.on ? Color.accent : root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.bodySmall
        }
        MouseArea { id: newArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: { if (!nameAsker.running) nameAsker.running = true } }
        PanelToolTip { visible: newArea.containsMouse; text: "Make a new project in ~/Projects, with git set up"; fontFamily: root.fontFamily }
      }
      // Browse: any other folder, through a normal folder chooser.
      Rectangle {
        id: browseChip
        visible: root.squadZenity
        width: browseLabel.implicitWidth + Style.space(22)
        height: browseLabel.implicitHeight + Style.space(14)
        radius: Style.cornerRadius
        color: browseArea.containsMouse ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.1) : "transparent"
        border.width: 1
        border.color: root.soft(root.foreground, 0.3)
        Text {
          id: browseLabel
          anchors.centerIn: parent
          textFormat: Text.PlainText
          text: "Browse..."
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.bodySmall
        }
        MouseArea { id: browseArea; anchors.fill: parent; hoverEnabled: true; cursorShape: Qt.PointingHandCursor; onClicked: { if (!folderBrowser.running) folderBrowser.running = true } }
        PanelToolTip { visible: browseArea.containsMouse; text: fp.forSquad ? "Pick any other folder (a plain folder is git-initialized after you confirm)" : "Pick any other folder"; fontFamily: root.fontFamily }
      }
    }
    Text {
      visible: root.squadRepos.length === 0 && root.squadRepo === "" && root.squadNewName === ""
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: "No git repos found in ~/Projects yet. Make a new project or browse to a folder."
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
    Rectangle {
      id: hiddenFoldersToggle
      visible: !fp.forSquad && root.hiddenFolderRepos().length > 0
      width: parent.width
      height: Style.space(32)
      radius: Style.cornerRadius
      color: root.showHiddenFolders ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.1) : "transparent"
      border.width: 1
      border.color: root.soft(root.foreground, 0.3)
      Text {
        anchors.centerIn: parent
        textFormat: Text.PlainText
        text: (root.showHiddenFolders ? "\u2304 " : "\u203a ") + root.pluginText("picker.hiddenFolders").arg(root.hiddenFolderRepos().length)
        color: root.showHiddenFolders ? Color.accent : root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.bodySmall
      }
      MouseArea {
        anchors.fill: parent
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor
        onClicked: root.showHiddenFolders = !root.showHiddenFolders
      }
    }
    // Restore/hide failures: one calm line, never a card.
    Text {
      width: parent.width
      visible: !fp.forSquad && root.folderActionError !== ""
      wrapMode: Text.WordWrap
      text: root.folderActionError
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
    Flow {
      width: parent.width
      visible: !fp.forSquad && root.showHiddenFolders
      spacing: fp.folderGridSpacing
      Repeater {
        model: root.hiddenFolderRepos()
        Rectangle {
          id: hiddenRepoChip
          required property string modelData
          readonly property var usageItems: root.folderUsageEntries(modelData)
          readonly property bool on: root.squadRepo === modelData
          width: fp.folderChipWidth
          height: fp.folderChipHeight
          radius: Style.cornerRadius
          color: hiddenRepoHover.hovered ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.06)
                                         : Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.04)
          border.width: on ? 1 : 0
          border.color: root.soft(Color.accent, 0.5)
          Column {
            anchors.centerIn: parent
            width: parent.width - Style.space(12)
            spacing: Style.space(4)
            Text {
              width: parent.width - hiddenRepoControls.implicitWidth - Style.space(12)
              horizontalAlignment: Text.AlignLeft
              textFormat: Text.PlainText
              text: root.folderName(hiddenRepoChip.modelData)
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.bodySmall
              fontSizeMode: Text.HorizontalFit
              minimumPixelSize: Style.font.caption * 0.75
              wrapMode: Text.NoWrap
              maximumLineCount: 1
              elide: Text.ElideNone
            }
            FolderUsageLine { width: parent.width; entries: hiddenRepoChip.usageItems; active: true }
          }
          HoverHandler { id: hiddenRepoHover }
          MouseArea {
            id: hiddenRepoChipMouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: { root.squadRepo = hiddenRepoChip.modelData; root.squadNewName = "" }
          }
          Row {
            id: hiddenRepoControls
            anchors.top: parent.top
            anchors.right: parent.right
            anchors.margins: Style.space(4)
            spacing: Style.space(2)
            Rectangle {
              id: hiddenRepoRestoreAction
              readonly property bool hovered: hiddenRepoRestoreArea.containsMouse
              readonly property bool available: root.folderPreferencesReady && !root.folderPreferenceBusy
              implicitWidth: hiddenRepoRestoreText.implicitWidth + Style.space(14)
              height: Style.space(22)
              radius: Style.cornerRadius
              color: hiddenRepoRestoreArea.containsMouse ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.16)
                     : Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.08)
              border.width: 1
              border.color: root.soft(Color.accent, 0.5)
              Text {
                id: hiddenRepoRestoreText
                anchors.centerIn: parent
                textFormat: Text.PlainText
                text: root.pluginText("picker.restoreButton")
                color: Color.accent
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
              }
              MouseArea {
                id: hiddenRepoRestoreArea
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: hiddenRepoRestoreAction.available ? Qt.PointingHandCursor : Qt.ArrowCursor
                onClicked: if (hiddenRepoRestoreAction.available) root.restoreFolder(hiddenRepoChip.modelData)
              }
              PanelToolTip { visible: hiddenRepoRestoreAction.hovered; text: root.pluginText("picker.restore"); fontFamily: root.fontFamily }
            }
          }
          PanelToolTip {
            visible: !hiddenRepoRestoreAction.hovered && hiddenRepoHover.hovered
            text: root.safeTooltipText(hiddenRepoChip.modelData)
            fontFamily: root.fontFamily
          }
        }
      }
    }
  component FolderUsageLine: Item {
    id: usageLine
    property var entries: []
    property bool active: true
    readonly property real lineHeight: Style.font.caption * 1.25
    implicitHeight: active ? lineHeight * 2 : 0
    height: implicitHeight
    visible: active
    Text {
      y: 0
      width: usageLine.width
      height: usageLine.lineHeight
      visible: usageLine.entries.length > 0
      textFormat: Text.PlainText
      text: usageLine.entries.length ? usageLine.entries[0].text : ""
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
      font.bold: true
      elide: Text.ElideRight
      maximumLineCount: 1
    }
    Text {
      y: usageLine.lineHeight
      width: usageLine.width
      height: usageLine.lineHeight
      visible: usageLine.entries.length > 1
      textFormat: Text.PlainText
      text: usageLine.entries.slice(1).map(function(item) { return item.text }).join(" · ")
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption * 0.85
      fontSizeMode: Text.HorizontalFit
      minimumPixelSize: Style.font.caption * 0.65
      wrapMode: Text.NoWrap
      maximumLineCount: 1
      elide: Text.ElideNone
    }
  }
  component FolderActionButton: Rectangle {
    id: folderAction
    property string glyph: ""
    property string tip: ""
    property bool emphasized: false
    property bool available: true
    readonly property bool hovered: folderActionArea.containsMouse
    signal triggered()
    width: Style.space(18)
    height: width
    radius: Style.cornerRadius
    color: hovered ? Qt.rgba(Color.accent.r, Color.accent.g, Color.accent.b, 0.16) : "transparent"
    Text {
      anchors.centerIn: parent
      textFormat: Text.PlainText
      text: folderAction.glyph
      color: folderAction.emphasized ? Color.accent : root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
    MouseArea {
      id: folderActionArea
      anchors.fill: parent
      hoverEnabled: true
      cursorShape: folderAction.available ? Qt.PointingHandCursor : Qt.ArrowCursor
      onClicked: if (folderAction.available) folderAction.triggered()
    }
    PanelToolTip { visible: folderAction.hovered; text: folderAction.tip; fontFamily: root.fontFamily }
  }
}
