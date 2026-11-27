// Constance's "no idle ending" tidy-up phase.
//
// When a goal's real work is done she does not stop: the checklist's leftover
// items are the tidy-up list (final tests, full suite run, version bump,
// changelog, README/docs, the report itself, tidy-up). This module is the pure
// logic the driver will wire in later; it reads plain data, touches no files.
//
// phase() says where the goal stands:
//   "work"  - at least one open item/job/queued task is not tidy work.
//   "tidy"  - nothing real is left: every open item is a tidy item, OR every
//             open job/queued task is tidy work (either signal alone is
//             enough; the two are expected to describe the same work).
//   "done"  - nothing is open at all.
//
// release() says how many of her copy slots she can lend to the other agents
// right now: none while real work remains, all but the slots her tidy jobs
// still occupy once only tidy work is left, everything when done.
//
// canStartNextGoal() says whether the same folder's next queued goal may
// start: only once tidy-up needs no more file edits — an open job with files
// blocks, a read-only report job (no files) never does.
//
// isTidyItem() is keyword-based on purpose: tidy items are short checklist
// lines, and a false "tidy" only releases spare slots early — "done" still
// requires literally nothing open, so it can never fire early.

const TIDY_PATTERNS = [
  /\bfinal\s+(tests?|checks?|run|pass|verification)\b/i,
  /\bfull\s+(test\s+)?suite\b/i,
  /\bversion\s+bump\b|\bbump\s+(the\s+)?version\b/i,
  /\bchangelog\b/i,
  /\breadme\b/i,
  /\bdocs?\b|\bdocumentation\b/i,
  /\breport\b/i,
  /\btidy(?:-?up)?\b/i,
];

// Strong work verbs: an item that asks for a change is never tidy-up, even
// when it mentions a tidy word ("fix the report rendering bug", "add docs").
const WORK_VERB = /\b(fix|fixes|fixed|implement|implements|add|adds|refactor|migrate|rewrite|debug|repair|remove|delete|change|patch|port)\b/i;

// True when a checklist item / task text reads as tidy-up work: a tidy keyword
// and no work verb. Keyword-based on purpose — a false "tidy" only releases
// spare slots early; "done" still requires literally nothing open.
export function isTidyItem(text) {
  const s = String(text ?? "");
  return !WORK_VERB.test(s) && TIDY_PATTERNS.some((re) => re.test(s));
}

// Job statuses that still count as open work (same idea as the checklist's
// OPEN set, plus the stuck states: a conflict or a send-back is not done).
const OPEN_JOB = new Set(["waiting", "held", "running", "finished", "sent back", "conflict"]);

const isOpenJob = (j) => j !== null && typeof j === "object" && OPEN_JOB.has(j.status);
// Queue entries are pending tasks; treat a missing status as pending and skip
// handed/expired/done entries.
const isOpenTask = (t) =>
  t !== null && typeof t === "object" &&
  (t.status === undefined || t.status === "pending" || t.status === "queued");

const jobText = (j) => String(j.task || j.title || "");
const taskText = (t) => String(t.task || t.title || t.text || "");
const itemText = (i) => String((i && typeof i === "object" ? i.text : i) ?? "");

// { items: [{ text, done }], jobs, queue } -> "work" | "tidy" | "done".
// `items` are the goal checklist's open items (done ones are ignored);
// `jobs` are job records with a status; `queue` is the pending-task list.
// Any of the three may be omitted or empty.
export function phase({ items = [], jobs = [], queue = [] } = {}) {
  const openItems = (Array.isArray(items) ? items : []).filter((i) => i && !(typeof i === "object" && i.done));
  const openWork = [
    ...(Array.isArray(jobs) ? jobs : []).filter(isOpenJob),
    ...(Array.isArray(queue) ? queue : []).filter(isOpenTask),
  ];
  if (!openItems.length && !openWork.length) return "done";
  const itemsTidy = openItems.length > 0 && openItems.every((i) => isTidyItem(itemText(i)));
  const workTidy = openWork.length > 0 && openWork.every((w) => isTidyItem(isOpenJob(w) ? jobText(w) : taskText(w)));
  return itemsTidy || workTidy ? "tidy" : "work";
}

// { phase, running, max } -> slots Constance can give the other agents now.
// `running` is the slots her remaining (tidy) jobs occupy or will occupy;
// `max` is her copy-slot limit. Work keeps every slot, tidy keeps only those,
// done gives them all.
export function release({ phase: p, running = 0, max = 0 } = {}) {
  const r = Math.max(0, Number(running) || 0);
  const m = Math.max(0, Number(max) || 0);
  if (p === "tidy") return Math.max(0, m - r);
  if (p === "done") return m;
  return 0;
}

// { phase, jobs } -> true when the same folder's next queued goal may start:
// tidy-up needs no more file edits. Only tidy/done phases qualify, and no open
// job may still hold files — read-only report jobs (files: []) never block.
export function canStartNextGoal({ phase: p, jobs = [] } = {}) {
  if (p === "work") return false;
  return !(Array.isArray(jobs) ? jobs : []).filter(isOpenJob)
    .some((j) => Array.isArray(j.files) && j.files.length > 0);
}
