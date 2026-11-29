import QtQuick
import qs.Commons
import qs.Ui

// Red banner at the top of the Constance screen while any worker runs at "host"
// sandbox level (bin/constance-levels.mjs). Outside the sandbox the promises
// "no push / no spend / no home writes" can't be kept, so it stays up until the
// level expires. `levels` is the list of active host entries shaped
// {agent, folder, expiresAt, exposes, promisesLost}; empty or missing = hidden.
Item {
  id: banner

  property var root
  property var levels: []

  readonly property var pad: Style.space(10)
  readonly property var entries: Array.isArray(levels)
    ? levels.filter(function (e) { return e && typeof e === "object"; })
    : []

  visible: entries.length > 0
  height: visible ? rows.implicitHeight + banner.pad * 2 : 0
  width: parent ? parent.width : 0

  function whenText(v) {
    if (v === undefined || v === null || v === "") return ""
    var s = String(v)
    var n = Number(s)
    var d = isNaN(n) ? new Date(s) : new Date(n)
    if (isNaN(d.getTime())) return s
    return Qt.formatDateTime(d, "MMM d, h:mm AP")
  }

  function promiseText(e) {
    var fallback = "No push / no spend / no home writes can't be enforced."
    var p = e ? e.promisesLost : null
    if (p === undefined || p === null) return fallback
    if (Array.isArray(p)) {
      var names = []
      for (var i = 0; i < p.length; i++) {
        var s = String(p[i] || "").trim()
        if (s) names.push(s)
      }
      if (!names.length) return fallback
      var joined = names.join(" / ")
      return joined.charAt(0).toUpperCase() + joined.slice(1) + " can't be enforced."
    }
    var t = String(p).trim()
    if (!t) return fallback
    return /[.!?]$/.test(t) ? t : t + "."
  }

  function lineText(e) {
    var agent = String(e.agent || "?")
    var folder = String(e.folder || e.project || "?")
    var until = whenText(e.expiresAt)
    return "Host level: " + agent + " runs OUTSIDE the sandbox in " + folder +
      (until ? " until " + until : "") + ". " + promiseText(e)
  }

  Rectangle {
    anchors.fill: parent
    color: "#d32f2f"
  }

  Column {
    id: rows
    x: banner.pad
    y: banner.pad
    width: Math.max(0, banner.width - banner.pad * 2)
    spacing: Style.space(4)

    Repeater {
      model: banner.entries
      delegate: Text {
        required property var modelData
        width: rows.width
        textFormat: Text.PlainText
        text: banner.lineText(modelData)
        color: "white"
        font.family: banner.root ? banner.root.fontFamily : Style.font.family
        font.pixelSize: Style.font.bodySmall
        wrapMode: Text.Wrap
      }
    }
  }
}
