import QtQuick

// A title whose letters run along the usage gradient on a plain background:
// green on the first letter through red on the last. A space keeps its own
// width (a lone space in a Text measures as nothing) and takes no colour step.
Row {
  id: title

  property string text: ""
  property var colorAt: null          // function(p), p from 0 to 1, returns a colour
  property color fallback: "white"
  property string fontFamily: ""
  property real pixelSize: 14

  readonly property var letters: {
    var total = title.text.replace(/ /g, "").length
    var out = [], n = 0
    for (var i = 0; i < title.text.length; i++) {
      var ch = title.text.charAt(i)
      out.push({ ch: ch, t: total > 1 ? Math.min(1, n / (total - 1)) : 0 })
      if (ch !== " ") n++
    }
    return out
  }

  spacing: 0

  TextMetrics {
    id: spaceMetrics
    font.family: title.fontFamily
    font.pixelSize: title.pixelSize
    font.bold: true
    text: " "
  }

  Repeater {
    model: title.letters
    Text {
      required property var modelData
      textFormat: Text.PlainText
      text: modelData.ch
      width: modelData.ch === " " ? spaceMetrics.advanceWidth : implicitWidth
      color: title.colorAt ? title.colorAt(modelData.t) : title.fallback
      font.family: title.fontFamily
      font.pixelSize: title.pixelSize
      font.bold: true
    }
  }
}
