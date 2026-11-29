import QtQuick
import qs.Commons
import qs.Ui
import "panel/widgets"

// Plan detection, panel part: one calm line per agent saying which plan its own
// login reports. Data is agent.planDetect from data.json — the shape
// bin/plan-detect.mjs detectPlan/applyPick produces and bin/collect.mjs stores:
// { plan, name, known, candidates[], why, pickedByYou, source, missing,
//   checkedAt }. `agent` is one agent record; `root` is the Panel, whose
// writeSetting runs bin/settings-set.mjs. When detection can't tell the plan
// apart, each candidate gets a chip; a click saves constancePlanPick
// (settings-set.mjs constancePlanPick <agent> <planId>) and the kept pick's
// chip stays on. Missing data is one quiet line, never a guess.
Item {
  id: planPick
  property var root
  property var agent
  // Children take these under other names: `root: root` on a child names the child's own property.
  readonly property var panelRoot: root

  readonly property var agentRecord: agent && typeof agent === "object" ? agent : null
  readonly property var pd: agentRecord && agentRecord.planDetect && typeof agentRecord.planDetect === "object" ? agentRecord.planDetect : null
  readonly property string agentId: agentRecord && agentRecord.id !== undefined && agentRecord.id !== null ? String(agentRecord.id) : ""
  readonly property string agentName: {
    var n = agentRecord && agentRecord.name !== undefined && agentRecord.name !== null ? String(agentRecord.name) : ""
    return n !== "" ? n : planPick.agentId
  }
  readonly property var candidates: pd && Array.isArray(pd.candidates) ? pd.candidates : []
  readonly property bool known: pd ? pd.known === true : false
  readonly property string planText: {
    if (!pd) return ""
    var n = pd.name === undefined || pd.name === null ? "" : String(pd.name)
    var p = pd.plan === undefined || pd.plan === null ? "" : String(pd.plan)
    return n !== "" ? n : p
  }
  readonly property string whyText: pd && pd.why !== undefined && pd.why !== null ? String(pd.why) : ""
  readonly property string lineText: {
    if (!pd) return ""
    if (planPick.known && planPick.planText !== "") return "Plan: " + planPick.planText
    var w = planPick.whyText
    return "Plan: unknown" + (w !== "" ? " — " + w : "")
  }
  function pad2(n) { return n < 10 ? "0" + n : String(n) }
  readonly property string checkedText: {
    if (!pd || pd.checkedAt === undefined || pd.checkedAt === null || pd.checkedAt === "") return ""
    var t = String(pd.checkedAt)
    var d = new Date(t)
    if (!isNaN(d.getTime()))
      return "checked " + d.getFullYear() + "-" + planPick.pad2(d.getMonth() + 1) + "-" + planPick.pad2(d.getDate())
        + " " + planPick.pad2(d.getHours()) + ":" + planPick.pad2(d.getMinutes())
    return "checked " + t
  }

  function writePick(candidateId) {
    if (panelRoot && typeof panelRoot.writeSetting === "function" && planPick.agentId !== "")
      panelRoot.writeSetting(["constancePlanPick", planPick.agentId, String(candidateId)])
  }
  function isKeptPick(candidateId) {
    if (!pd || pd.pickedByYou !== true) return false
    var p = pd.plan === undefined || pd.plan === null ? "" : String(pd.plan)
    return p !== "" && p === String(candidateId)
  }
  function candidateLabel(candidateId) { return String(candidateId === undefined || candidateId === null ? "" : candidateId) }

  implicitWidth: 360
  implicitHeight: planCol.implicitHeight
  visible: planPick.pd !== null

  Column {
    id: planCol
    width: parent.width
    spacing: Style.space(4)

    Flow {
      width: parent.width
      spacing: Style.space(6)
      Text {
        textFormat: Text.PlainText
        text: planPick.lineText
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.bodySmall
        height: Style.font.bodySmall * 1.3
        verticalAlignment: Text.AlignVCenter
        width: parent.width
        wrapMode: Text.WordWrap
      }
      Repeater {
        model: planPick.known ? [] : planPick.candidates
        MiniChip {
          required property var modelData
          root: planPick.panelRoot
          label: planPick.candidateLabel(modelData)
          tip: "This is " + planPick.agentName + "'s plan"
          on: planPick.isKeptPick(modelData)
          onClicked: planPick.writePick(modelData)
        }
      }
    }

    Text {
      visible: planPick.checkedText !== ""
      width: parent.width
      textFormat: Text.PlainText
      text: planPick.checkedText
      color: root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
      opacity: 0.7
    }
  }
}
