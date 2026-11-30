import QtQuick
import qs.Commons
import qs.Ui
import "panel/widgets"

// Constance first-run card (item 14): on a new machine she asks once, before the
// first real job, for the brain, per-agent plan and sandbox choices — all on
// one card. `root` is the Panel; the card data is root.constance.board.firstRun
// (bin/constance-statusview.mjs -> firstRunCard() in bin/constance-firstrun.mjs):
// { needed, brain:{pick,why,needsConfirm}, plans:[{agent,plan,known,why}],
//   sandbox:{level,why}, missing:[ids], error? }. Hidden (height 0) once
//   needed is not true. Confirm saves constanceFirstRunDone through writeSetting.
Item {
  id: firstRunCard

  required property var root

  readonly property var fr: root.constance && root.constance.board ? root.constance.board.firstRun : null
  readonly property bool show: fr !== null && fr !== undefined && fr.needed === true

  visible: show
  width: parent.width
  height: show ? cardCol.implicitHeight : 0

  function planText(p) {
    if (!p || typeof p !== "object") return ""
    var plan = p.plan
    if (plan !== null && plan !== undefined && typeof plan === "object") plan = plan.id || plan.name || null
    if (plan !== null && plan !== undefined && p.known === true) return String(plan)
    return "unknown (" + (p.why || "no plan reported") + ")"
  }

  function levelText(level) {
    var s = String(level || "strict")
    return s.charAt(0).toUpperCase() + s.slice(1)
  }

  Column {
    id: cardCol
    width: parent.width
    spacing: Style.space(4)

    Text {
      width: parent.width
      textFormat: Text.PlainText
      text: "First run: check these once"
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.bodySmall
      font.bold: true
      height: Style.font.bodySmall * 1.3
      verticalAlignment: Text.AlignVCenter
    }
    Repeater {
      model: firstRunCard.fr && Array.isArray(firstRunCard.fr.plans) ? firstRunCard.fr.plans : []
      Text {
        width: cardCol.width
        textFormat: Text.PlainText
        text: (modelData && modelData.agent ? modelData.agent : "?") + ": " + firstRunCard.planText(modelData)
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.bodySmall
      }
    }
    Text {
      visible: firstRunCard.fr && firstRunCard.fr.brain
      width: parent.width
      textFormat: Text.PlainText
      text: "Lead: " + (firstRunCard.fr && firstRunCard.fr.brain ? firstRunCard.fr.brain.pick : "") +
            " (" + (firstRunCard.fr && firstRunCard.fr.brain ? firstRunCard.fr.brain.why : "") + ")"
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.bodySmall
    }
    Text {
      visible: firstRunCard.fr && firstRunCard.fr.sandbox
      width: parent.width
      textFormat: Text.PlainText
      text: "Sandbox: " + firstRunCard.levelText(firstRunCard.fr && firstRunCard.fr.sandbox ? firstRunCard.fr.sandbox.level : "strict") +
            " (" + (firstRunCard.fr && firstRunCard.fr.sandbox ? firstRunCard.fr.sandbox.why : "") + ")"
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.bodySmall
    }
    Text {
      visible: firstRunCard.fr && Array.isArray(firstRunCard.fr.missing) && firstRunCard.fr.missing.length > 0
      width: parent.width
      textFormat: Text.PlainText
      text: "Not installed: " + (firstRunCard.fr && Array.isArray(firstRunCard.fr.missing) ? firstRunCard.fr.missing.join(", ") : "")
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.bodySmall
    }
    Text {
      visible: firstRunCard.fr && firstRunCard.fr.error
      width: parent.width
      textFormat: Text.PlainText
      text: "Setup card unreadable: " + (firstRunCard.fr ? firstRunCard.fr.error : "")
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.bodySmall
    }
    MiniChip {
      root: firstRunCard.root
      label: "Confirm"
      tip: "The brain, plans and sandbox above are right; don't ask again."
      strong: true
      onClicked: root.writeSetting(["constanceFirstRunDone", "true"])
    }
  }
}
