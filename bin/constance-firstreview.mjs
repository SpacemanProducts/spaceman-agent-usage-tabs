// First review by a free worker: a routine landed job gets a cheap read-only
// review before the Lead Chef sees it. riskOf() flags diffs that touch the
// plumbing itself (sandbox, guard, pacing, credentials, merging) — those
// always go to the lead. reviewPrompt() builds the read-only prompt with the
// VERDICT contract, parseVerdict() reads the reply, and route() decides
// "auto-accept" vs "lead". Everything is pure: no waiting, no handouts, no
// side effects, so it can never block a job.

const clip = (s, n) => {
  const t = String(s ?? "");
  return t.length <= n ? t : t.slice(0, n - 1) + "…";
};

// One entry per risky area: label shown in `why`, regex tested against every
// changed file path and against the whole diff text.
const RISKY = [
  ["sandbox", /constance-sandbox|bwrap/i],
  ["security/guard", /constance-guard|safeGit|constance-git/i],
  ["limits/pacing", /constance-pace|constance-wall|limits|pause/i],
  ["credentials", /token|oauth|keyring|credentials|auth/i],
  ["merging", /selfmerge|autoland|mergelock|merge|revert/i],
  ["launch/jobs", /constance-levels|constance-jobs|constance-handouts|constance-agents|constance-worktree|constance-brain|constance-firstrun|constance-instances|constance-pool|settings-set/i],
];

const filesOf = (job, changedFiles) => {
  const f = changedFiles ?? job?.changedFiles ?? job?.files;
  if (Array.isArray(f)) return f.map(String);
  if (typeof f === "string" && f) return f.split("\n").map((s) => s.trim()).filter(Boolean);
  return [];
};

const diffOf = (job, diffText) => String(diffText ?? job?.diff ?? "");

// Is this job risky enough that only the Lead Chef may accept it? `why`
// lists each area hit, e.g. "file bin/constance-sandbox.mjs touches sandbox"
// or "diff touches merging". Over-flagging is safe: it only means a human-
// equivalent review, never an unsafe auto-accept.
export function riskOf(job, changedFiles, diffText) {
  const files = filesOf(job, changedFiles);
  const diff = diffOf(job, diffText);
  const why = [];
  for (const [label, re] of RISKY) {
    for (const f of files) {
      if (re.test(f) && !why.includes(`file ${f} touches ${label}`)) why.push(`file ${f} touches ${label}`);
    }
    if (re.test(diff) && !why.includes(`diff touches ${label}`)) why.push(`diff touches ${label}`);
  }
  return { risky: why.length > 0, why };
}

const TASK_CHARS = 500;   // task summary length inside the prompt
const DIFF_CHARS = 8000;  // diff length inside the prompt
const REPORT_CHARS = 2000; // the agent's own report length inside the prompt

// The read-only review prompt. The reviewer is told to change nothing and to
// make its FIRST line exactly "VERDICT: PASS" or "VERDICT: FAIL", with the
// reasons on the lines after.
export function reviewPrompt(job, diffText, report) {
  const task = clip(job?.task || job?.summary || "", TASK_CHARS);
  const lines = [
    `You are doing a first review of a finished job. This is READ-ONLY: read the diff and report, change nothing, run nothing that writes.`,
    ``,
    `Job ${job?.id ?? "?"} by ${job?.agent || "unknown agent"}:`,
    `Task: ${task}`,
    ``,
    `Agent's report:`,
    clip(report ?? job?.report ?? "(none)", REPORT_CHARS),
    ``,
    `Diff:`,
    clip(diffText ?? job?.diff ?? "(no diff)", DIFF_CHARS),
    ``,
    `Does the diff do what the task asked, and is it safe to keep?`,
    `Answer with your FIRST line exactly one of:`,
    `VERDICT: PASS`,
    `VERDICT: FAIL`,
    `then the reasons on the lines after. No other verdict words on the first line.`,
  ];
  return lines.join("\n");
}

// Parse a review reply into { verdict, reasons }. verdict is "pass" or "fail"
// only when the first line is exactly "VERDICT: PASS" / "VERDICT: FAIL"
// (case-insensitive, trailing text allowed); anything else — empty, garbled,
// a verdict on a later line — is "unclear". reasons are the non-empty lines
// after the verdict line, or the whole reply when unclear.
export function parseVerdict(text) {
  const lines = String(text ?? "").split("\n");
  const first = lines.findIndex((l) => l.trim() !== "");
  if (first === -1) return { verdict: "unclear", reasons: [] };
  const m = lines[first].trim().match(/^VERDICT:\s*(PASS|FAIL)\b/i);
  if (!m) return { verdict: "unclear", reasons: lines.map((l) => l.trim()).filter(Boolean) };
  return {
    verdict: m[1].toUpperCase() === "PASS" ? "pass" : "fail",
    reasons: lines.slice(first + 1).map((l) => l.trim()).filter(Boolean),
  };
}

// Where the reviewed job goes next. "lead" whenever the job is risky, the job
// itself failed, the verdict is fail or unclear (disputed), or the reviewer
// passed it while the agent never claimed a pass. Only a clean pass on a
// clean job auto-accepts. Pure: callers do the handout.
export function route({ risky, verdict, jobStatus, agentClaimedPass } = {}) {
  const failed = jobStatus === "failed" || jobStatus === "error";
  if (risky || failed) return "lead";
  if (verdict !== "pass") return "lead";
  if (agentClaimedPass === false) return "lead";
  return "auto-accept";
}
