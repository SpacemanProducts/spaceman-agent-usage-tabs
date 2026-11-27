import QtQuick
import QtQuick.Controls
import Quickshell
import qs.Commons
import qs.Ui

// Multi-instance overview: one compact line per Constance instance, then the
// shared Devin pool line. Data comes from `overview` shaped like
// bin/constance-overview.mjs overview():
//   { rows: [{id, state, folder, goal, itemsDone, currentItem, devinsRunning}],
//     totalRunning, poolMax, metric }
// currentItem is a checklist item ({n, text, ...}) or null; metric is a number
// or the string "not available".
Column {
  id: instanceOverview

  // The overview object (or null); the parent binds this.
  property var overview: null
  // Theme colors from the panel: foreground/dim text and the UI font.
  property color foreground: "white"
  property color dim: foreground
  property string fontFamily: ""

  readonly property var rows: overview && Array.isArray(overview.rows) ? overview.rows : []
  function itemText(it) {
    if (!it) return "—"
    var t = String(it.text || "").trim()
    var n = it.n !== undefined && it.n !== null && it.n !== "" ? String(it.n) + ". " : ""
    return n + (t || "—")
  }
  function metricText() {
    var m = overview ? overview.metric : null
    if (m === "not available" || m === null || m === undefined || m === "") return "not available"
    return String(m) + "%"
  }

  visible: rows.length > 0
  spacing: Style.space(2)

  Repeater {
    model: instanceOverview.rows
    delegate: Text {
      required property var modelData
      width: instanceOverview.width
      textFormat: Text.PlainText
      text: "Constance " + modelData.id + " · " + modelData.state + " · "
        + (modelData.folder || "") + " · " + (modelData.goal || "")
        + " · items " + modelData.itemsDone + " · now " + instanceOverview.itemText(modelData.currentItem)
        + " · " + modelData.devinsRunning + " Devins"
      color: instanceOverview.foreground
      font.family: instanceOverview.fontFamily
      font.pixelSize: Style.font.bodySmall
      elide: Text.ElideRight
    }
  }
  Text {
    visible: instanceOverview.visible
    width: instanceOverview.width
    textFormat: Text.PlainText
    text: "Devins " + (instanceOverview.overview ? instanceOverview.overview.totalRunning : 0)
      + " of " + (instanceOverview.overview ? instanceOverview.overview.poolMax : 0)
      + " · today's Devin metric " + instanceOverview.metricText()
    color: instanceOverview.dim
    font.family: instanceOverview.fontFamily
    font.pixelSize: Style.font.bodySmall
    elide: Text.ElideRight
  }
}
