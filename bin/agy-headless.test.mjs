import assert from "node:assert/strict";
import { buildArgs, checkModel, judgeResult, REVIEW_SCHEMA, EFFORTS, MODES, DEFAULT_TIMEOUT_SEC } from "./agy-headless.mjs";

// agy-headless.mjs is pure (all inputs injected), so no home folder, CLI or
// network is needed; nothing here touches HOME at all.

// --- buildArgs ---

// 1. Always carries --output-format json and --print-timeout; the prompt is
//    attached to --print as "--print=<prompt>" and is the LAST argv element
//    (agy 1.5.20 would take the next argv word as the prompt, so a bare
//    --print followed by flags fails). The default timeout is 1800s and
//    there are no notes.
let argv = buildArgs({ prompt: "hello" });
assert.equal(argv.at(-1), "--print=hello", "prompt is attached to --print and last");
assert.ok(!argv.includes("--print"), "no bare --print remains");
assert.ok(argv.includes("--output-format") && argv.includes("json"));
const ti = argv.indexOf("--print-timeout");
assert.equal(argv[ti + 1], "1800s");
assert.equal(argv.notes, undefined, "no notes on a clean call");

// 1b. A prompt that starts with "-" still lands inside the attached flag,
//     never as a bare argv word that could be parsed as a flag.
argv = buildArgs({ prompt: "--effort high do it" });
assert.equal(argv.at(-1), "--print=--effort high do it");
assert.ok(!argv.includes("--effort"), "prompt text never becomes a real flag");
assert.equal(DEFAULT_TIMEOUT_SEC, 1800);

// 2. A custom timeout is floored and formatted "<n>s".
argv = buildArgs({ prompt: "p", timeoutSec: 12.9 });
assert.equal(argv[argv.indexOf("--print-timeout") + 1], "12s");
argv = buildArgs({ prompt: "p", timeoutSec: 0 });
assert.equal(argv[argv.indexOf("--print-timeout") + 1], "0s", "0 waits forever");

// 3. Bad effort and bad mode are omitted and land on argv.notes.
argv = buildArgs({ prompt: "p", effort: "turbo", mode: "yolo" });
assert.ok(!argv.includes("--effort"));
assert.ok(!argv.includes("--mode"));
assert.equal(argv.notes.length, 2);
assert.ok(argv.notes[0].includes("turbo") && argv.notes[1].includes("yolo"));

// 4. A bad timeout falls back to 1800s with a note; a negative timeout too.
argv = buildArgs({ prompt: "p", timeoutSec: -5 });
assert.equal(argv[argv.indexOf("--print-timeout") + 1], "1800s");
assert.equal(argv.notes.length, 1);
assert.ok(argv.notes[0].includes("-5"));

// 5. A valid effort and mode pass through lowercased/validated.
argv = buildArgs({ prompt: "p", effort: "HIGH", mode: "accept-edits" });
assert.deepEqual(argv.slice(argv.indexOf("--effort"), argv.indexOf("--effort") + 2), ["--effort", "high"]);
assert.deepEqual(argv.slice(argv.indexOf("--mode"), argv.indexOf("--mode") + 2), ["--mode", "accept-edits"]);
assert.ok(EFFORTS.includes("high") && MODES.includes("accept-edits"));

// 6. --model is passed through; a json-schema object is stringified; a
//    resumeId becomes --conversation before the prompt.
const schema = { type: "object", properties: { verdict: { type: "string" } } };
argv = buildArgs({ prompt: "do it", model: "gemini-x", jsonSchema: schema, resumeId: "conv-9" });
assert.deepEqual(argv.slice(argv.indexOf("--model"), argv.indexOf("--model") + 2), ["--model", "gemini-x"]);
const si = argv.indexOf("--json-schema");
assert.equal(argv[si + 1], JSON.stringify(schema));
assert.deepEqual(argv.slice(argv.indexOf("--conversation"), argv.indexOf("--conversation") + 2), ["--conversation", "conv-9"]);
assert.ok(argv.indexOf("--conversation") < argv.length - 1, "prompt still last");
// A string json-schema is passed as-is.
argv = buildArgs({ prompt: "p", jsonSchema: "{\"type\":\"object\"}" });
assert.equal(argv[argv.indexOf("--json-schema") + 1], "{\"type\":\"object\"}");

// --- checkModel ---

const MODELS = [
  "Fetching available models...",
  "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)",
  "gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)",
  "claude-opus-4-6\tClaude Opus 4.6",
  "gpt-oss-120b\tGPT-OSS-120b",
].join("\n");

// 7. id match, exact name match, name without the "(...)" suffix and
//    case-insensitivity all resolve to the model id.
let r = checkModel("gemini-4-hydrogen-high", MODELS);
assert.equal(r.ok, true); assert.equal(r.id, "gemini-4-hydrogen-high");
r = checkModel("GPT-OSS-120b", MODELS);
assert.equal(r.ok, true); assert.equal(r.id, "gpt-oss-120b");
r = checkModel("claude opus 4.6", MODELS);
assert.equal(r.ok, true); assert.equal(r.id, "claude-opus-4-6");
r = checkModel("Gemini 4 Hydrogen (High)", MODELS);
assert.equal(r.ok, true); assert.equal(r.id, "gemini-4-hydrogen-high");
// The "Fetching" banner is skipped, never parsed as a model.
r = checkModel("Fetching available models...", MODELS);
assert.equal(r.ok, false);

// 8. A bare "Gemini 4 Hydrogen" matches both (High) and (Low); the first is
//    taken and the why says so. An unknown name is refused.
r = checkModel("gemini 4 hydrogen", MODELS);
assert.equal(r.ok, true);
assert.equal(r.id, "gemini-4-hydrogen-high");
assert.ok(r.why.includes("2 models share it"));
r = checkModel("no-such-model", MODELS);
assert.equal(r.ok, false);
assert.equal(r.id, null);
assert.ok(r.why.includes("not in `agy models`"), `why was: ${r.why}`);

// 8b. Only Hydrogen effort variants listed, low first: a bare "Gemini 4
//     Hydrogen" pick must take -high, not the first entry. Any order gives
//     the same pick, and -high wins even when -xhigh is present.
const HYDROGEN = [
  "Fetching available models...",
  "gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)",
  "gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)",
  "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)",
  "gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (Extra)",
].join("\n");
r = checkModel("Gemini 4 Hydrogen", HYDROGEN);
assert.equal(r.ok, true);
assert.equal(r.id, "gemini-4-hydrogen-high", `why was: ${r.why}`);
assert.ok(r.why.includes("4 models share it"), `why was: ${r.why}`);
// Same list reversed: still -high, never first-listed.
const HYDROGEN_REV = HYDROGEN.split("\n").slice(1).reverse().join("\n");
r = checkModel("gemini 4 hydrogen", HYDROGEN_REV);
assert.equal(r.ok, true);
assert.equal(r.id, "gemini-4-hydrogen-high");
// With no -high on the list the strongest leftover wins over -low.
r = checkModel("Gemini 4 Hydrogen", [
  "gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)",
  "gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (Extra)",
].join("\n"));
assert.equal(r.id, "gemini-4-hydrogen-xhigh");
// Effort can also come from the display name alone ("(High)" suffix), and
// agy's "(Extra)" label is the xhigh level.
r = checkModel("Gemini 4 Hydrogen", [
  "gemini-4-hydrogen-a\tGemini 4 Hydrogen (Low)",
  "gemini-4-hydrogen-b\tGemini 4 Hydrogen (High)",
].join("\n"));
assert.equal(r.id, "gemini-4-hydrogen-b");
r = checkModel("Gemini 4 Neon", [
  "gemini-4-neon-low\tGemini 4 Neon (Low)",
  "gemini-4-neon-x\tGemini 4 Neon (Extra)",
].join("\n"));
assert.equal(r.id, "gemini-4-neon-x", "(Extra) counts as the xhigh effort");

// --- judgeResult ---

// 9. Success JSON after log lines on stdout: last object wins, usage fields
//    become tokens, text is the answer.
const successOut = [
  "agy: starting up",
  '{"status":"success","text":"done with the task","usage":{"input_tokens":120,"output_tokens":34}}',
].join("\n");
r = judgeResult({ code: 0, stdout: successOut, stderr: "" });
assert.equal(r.ok, true);
assert.equal(r.status, "success");
assert.equal(r.text, "done with the task");
assert.deepEqual(r.tokens, { input: 120, output: 34, total: 154 });
assert.equal(r.denied, false);
assert.equal(r.wall, false);

// 10. No usage reported -> tokens null; "result" field also counts as text.
r = judgeResult({ code: 0, stdout: '{"status":"ok","result":"all good"}', stderr: "" });
assert.equal(r.ok, true);
assert.equal(r.tokens, null);
assert.equal(r.text, "all good");
// A reported total alone is kept; input/output stay null.
r = judgeResult({ code: 0, stdout: '{"status":"success","usage":{"total_tokens":55}}', stderr: "" });
assert.deepEqual(r.tokens, { input: null, output: null, total: 55 });

// 11. Exit 0 but a permission/approval denial on stderr: ok false, denied true.
r = judgeResult({ code: 0, stdout: successOut, stderr: "tool call denied: requires approval" });
assert.equal(r.ok, false);
assert.equal(r.denied, true);
assert.ok(r.why.includes("denial"));

// 12. Non-zero exit is always a failure, even with a success-looking body.
r = judgeResult({ code: 1, stdout: successOut, stderr: "boom" });
assert.equal(r.ok, false);
assert.equal(r.status, "success");
assert.ok(r.why.includes("exit code 1"));

// 13. status "error" whose error text says RESOURCE_EXHAUSTED -> wall true.
r = judgeResult({ code: 0, stdout: '{"status":"error","error":"RESOURCE_EXHAUSTED: quota exceeded"}', stderr: "" });
assert.equal(r.ok, false);
assert.equal(r.status, "error");
assert.equal(r.wall, true);
// Same on the message field of a failed run.
r = judgeResult({ code: 0, stdout: '{"status":"failed","message":"limit reached for today"}', stderr: "" });
assert.equal(r.wall, true);

// 14. A SUCCESSFUL result whose answer text mentions quota is not a wall.
r = judgeResult({ code: 0, stdout: '{"status":"success","text":"the quota docs say limits reset weekly"}', stderr: "" });
assert.equal(r.ok, true);
assert.equal(r.wall, false);

// 15. Garbage stdout (no JSON object) -> ok false, status error, why says no JSON.
r = judgeResult({ code: 0, stdout: "not json at all\njust prose", stderr: "" });
assert.equal(r.ok, false);
assert.equal(r.status, "error");
assert.ok(r.why.includes("no JSON"), `why was: ${r.why}`);
// An object nested inside an array still counts: lastJsonObject finds the
// last balanced {...} fragment in the text.
r = judgeResult({ code: 0, stdout: '[{"status":"success"}]', stderr: "" });
assert.equal(r.ok, true);

// --- REVIEW_SCHEMA ---

// 16. The review verdict enum is exactly accept / send-back, both required.
assert.deepEqual(REVIEW_SCHEMA.properties.verdict.enum, ["accept", "send-back"]);
assert.deepEqual(REVIEW_SCHEMA.required, ["verdict", "note"]);
assert.equal(REVIEW_SCHEMA.additionalProperties, false);

console.log("agy-headless: all tests passed");
