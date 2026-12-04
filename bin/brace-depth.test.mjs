import assert from "node:assert/strict";
import { braceDepth } from "./brace-depth.mjs";

// Plain objects / arrays: depth counts only unclosed openers.
assert.equal(braceDepth("{}"), 0);
assert.equal(braceDepth("{"), 1);
assert.equal(braceDepth("{\"a\": 1}"), 0);
assert.equal(braceDepth("{\"a\": {\"b\": [1, 2]}}"), 0);
assert.equal(braceDepth("{\"a\": {\"b\": [1, 2]"), 2);
assert.equal(braceDepth("[1, [2, 3]]"), 0);
assert.equal(braceDepth("[]"), 0);
assert.equal(braceDepth("[{"), 2);

// Braces inside string contents are ignored.
assert.equal(braceDepth("{\"a\": \"{not a brace}\"}"), 0);
assert.equal(braceDepth("{\"a\": \"}\""), 1);
assert.equal(braceDepth("{\"a\": \"{{\""), 1);

// Escaped quotes inside strings: \\" does not end the string, so a brace
// after it is still inside the string.
assert.equal(braceDepth("{\"a\": \"\\\" } \\\{\"}"), 0);
assert.equal(braceDepth("{\"a\": \"\\\"\""), 1, "escaped quote keeps string open");
assert.equal(braceDepth("{\"a\": \"\\\\\"}"), 0, "escaped backslash then real close quote");

// Unterminated string -> null (the doc can never parse).
assert.equal(braceDepth("{\"a\": \"unterminated"), null);
assert.equal(braceDepth("\""), null);

// Ordinary text with no braces at all -> 0.
assert.equal(braceDepth(""), 0);
assert.equal(braceDepth("plain log line, no json here"), 0);
assert.equal(braceDepth("exit code 1"), 0);

// Text with only closers still goes negative — callers check depth <= 0.
assert.equal(braceDepth("}"), -1);

console.log("brace-depth.test.mjs: ok");
