// Reads the CLI help dump Constance keeps at <project>/.constance/cli-help.txt
// (headings like '=== claude --help', each section running to the next '=== ')
// and pulls out just the sections for one agent, so a delegate prompt can show
// the worker its own flags without pasting every CLI's help.
//
// flagNotesFor(agentId, text) returns the matching sections in file order:
// every '=== ' section whose command's first word is the agent's CLI
// (antigravity is 'agy', cursor is 'cursor-agent' or 'cursor'), skipping
// '--version' sections. Past 25 lines it keeps only the headings and option
// lines ('-…', each cut to 100 chars), capped at 25 lines. '' on no match.
// readCliHelp(projectDir) reads the file itself, '' on any error.
// Both are pure: they never throw and have no side effects; nothing calls
// them yet.
import fs from "node:fs";
import path from "node:path";

const MAX_LINES = 25;
const MAX_CHARS = 100;

// agentId -> the first words its help sections may start with. Anything not
// listed here matches a section whose command's first word is the agentId
// itself (claude, codex, grok, copilot, devin, kilo).
const CLI_ALIASES = {
  antigravity: ["agy"],
  cursor: ["cursor-agent", "cursor"],
};

export function readCliHelp(projectDir) {
  try {
    return fs.readFileSync(path.join(projectDir, ".constance", "cli-help.txt"), "utf8");
  } catch {
    return "";
  }
}

export function flagNotesFor(agentId, text) {
  try {
    if (!agentId || typeof text !== "string" || !text) return "";
    const clis = new Set([String(agentId).toLowerCase(), ...(CLI_ALIASES[String(agentId).toLowerCase()] || [])]);

    // Split into sections: a heading line ('=== <command>') plus the lines up
    // to the next heading. Command's first word decides the match; a command
    // ending in --version is skipped (it carries no flags).
    const sections = [];
    let head = null;
    let body = [];
    const flush = () => {
      if (head !== null) sections.push({ head, body });
      head = null;
      body = [];
    };
    for (const line of text.split("\n")) {
      if (line.startsWith("=== ")) {
        flush();
        head = line;
      } else if (head !== null) {
        body.push(line);
      }
    }
    flush();

    const picked = sections.filter((s) => {
      const cmd = s.head.slice(4).trim();
      const first = cmd.split(/\s+/)[0] || "";
      return clis.has(first.toLowerCase()) && !cmd.endsWith("--version");
    });
    if (!picked.length) return "";

    const lines = picked.flatMap((s) => [s.head, ...s.body]);
    if (lines.length <= MAX_LINES) return lines.join("\n");

    const kept = [];
    for (const s of picked) {
      kept.push(s.head);
      for (const line of s.body) {
        if (line.trimStart().startsWith("-")) kept.push(line.slice(0, MAX_CHARS));
      }
    }
    return kept.slice(0, MAX_LINES).join("\n");
  } catch {
    return "";
  }
}
