// Depth of a JSON fragment's open {/[ brackets, ignoring string contents.
// null when the fragment ends inside an unterminated string (a raw newline
// inside a JSON string is invalid, so that doc can never parse).
export function braceDepth(s) {
  let depth = 0, str = false, esc = false;
  for (const ch of s) {
    if (str) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') str = false;
    } else if (ch === '"') str = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") depth--;
  }
  return str ? null : depth;
}
