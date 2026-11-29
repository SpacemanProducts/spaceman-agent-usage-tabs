import QtQuick
import qs.Commons
import "panel/widgets"

// Constance's smart lead pick, panel part: which model the Lead Chef runs on.
// Data is root.constance.brain.lead from bin/constance-statusview.mjs
// ({ needsConfirm, leadWhy, model: { id, name, why }, options: [{ id, name }] });
// a click writes settings.json through root.writeSetting (bin/settings-set.mjs),
// the same path the Brain chips in PanelConstance.qml already use. PanelConstance.qml
// hosts this later; `root` is the Panel.
Item {
  id: leadPicker
  property var root
  // Children take these under other names: `root: root` on a child names the child's own property.
  readonly property var panelRoot: root

  readonly property var lead: panelRoot && panelRoot.constance && panelRoot.constance.brain && panelRoot.constance.brain.lead
    ? panelRoot.constance.brain.lead : null
  readonly property var leadModelInfo: lead && lead.model && typeof lead.model === "object" ? lead.model : ({})
  readonly property var leadOptions: lead && Array.isArray(lead.options) ? lead.options : []
  readonly property bool leadUnknown: leadModelInfo.id === undefined || leadModelInfo.id === null || leadModelInfo.id === ""
  readonly property string leadModelWhy: leadModelInfo.why === undefined || leadModelInfo.why === null ? "" : String(leadModelInfo.why)
  readonly property string leadWhyText: lead && lead.leadWhy ? String(lead.leadWhy) : ""
  readonly property string leadPickedName: {
    var b = panelRoot && panelRoot.constance ? panelRoot.constance.brain : null
    if (!b) return ""
    var n = b.name === undefined || b.name === null || b.name === "" ? "" : String(b.name)
    return n !== "" ? n : String(b.id || "")
  }
  // Auto is the effective pick while settings.json carries no constanceBrainModel override.
  readonly property bool leadAuto: !(panelRoot && panelRoot.userSettings && panelRoot.userSettings.constanceBrainModel)

  function writePick(args) {
    if (panelRoot && typeof panelRoot.writeSetting === "function") panelRoot.writeSetting(args)
  }
  function pickModel(id) { writePick(["constanceBrainModel", id === undefined || id === null ? "" : String(id)]) }
  function pickAuto() { pickModel("") }
  function keepPick() { writePick(["constanceBrainConfirmed", "true"]) }
  function leadOptionLabel(opt) {
    if (!opt || typeof opt !== "object") return String(opt === undefined || opt === null ? "" : opt)
    var n = opt.name === undefined || opt.name === null || opt.name === "" ? "" : String(opt.name)
    return n !== "" ? n : String(opt.id === undefined || opt.id === null ? "" : opt.id)
  }
  function isCurrentModel(opt) {
    var m = leadModelInfo
    if (!opt || typeof opt !== "object" || !m) return false
    var oid = opt.id === undefined || opt.id === null ? "" : String(opt.id)
    var oname = leadOptionLabel(opt)
    var mid = m.id === undefined || m.id === null ? "" : String(m.id)
    var mname = m.name === undefined || m.name === null ? "" : String(m.name)
    return (oid !== "" && oid === mid) || (oname !== "" && oname === mname)
  }

  implicitWidth: 360
  implicitHeight: leadCol.implicitHeight

  Column {
    id: leadCol
    width: parent.width
    spacing: Style.space(4)
    visible: leadPicker.lead !== null

    Flow {
      width: parent.width
      spacing: Style.space(6)
      Text {
        textFormat: Text.PlainText
        text: leadPicker.leadUnknown ? "Lead Chef model: unknown" : "Lead Chef model"
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.bodySmall
        font.bold: true
        height: Style.font.bodySmall * 1.3
        verticalAlignment: Text.AlignVCenter
      }
      Repeater {
        model: leadPicker.leadOptions
        MiniChip {
          required property var modelData
          root: leadPicker.panelRoot
          label: leadPicker.leadOptionLabel(modelData)
          tip: "Run the Lead Chef on " + leadPicker.leadOptionLabel(modelData)
          on: leadPicker.isCurrentModel(modelData)
          onClicked: leadPicker.pickModel(modelData && modelData.id)
        }
      }
      MiniChip {
        root: leadPicker.panelRoot
        label: "Auto"
        tip: "Let the smart pick choose the Lead Chef's model"
        on: leadPicker.leadAuto
        onClicked: leadPicker.pickAuto()
      }
    }

    // No live model resolved: one calm line with the picker's own reason, never a guess.
    Text {
      visible: leadPicker.leadUnknown && leadPicker.leadModelWhy !== ""
      width: parent.width
      textFormat: Text.PlainText
      wrapMode: Text.WordWrap
      text: leadPicker.leadModelWhy
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }

    // The automatic brain pick is waiting on the owner's confirmation.
    Flow {
      visible: leadPicker.lead !== null && leadPicker.lead.needsConfirm === true
      width: parent.width
      spacing: Style.space(6)
      Text {
        textFormat: Text.PlainText
        text: "Lead Chef picked: " + leadPicker.leadPickedName + (leadPicker.leadWhyText !== "" ? " — " + leadPicker.leadWhyText : "")
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
        height: Style.font.caption * 1.3
        verticalAlignment: Text.AlignVCenter
      }
      MiniChip {
        root: leadPicker.panelRoot
        label: "Keep it"
        tip: "Confirm this Lead Chef pick; she stops asking"
        onClicked: leadPicker.keepPick()
      }
    }
  }
}
