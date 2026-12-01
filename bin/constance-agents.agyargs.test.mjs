import assert from "node:assert/strict";
import { LAUNCH } from "./constance-agents.mjs";

const agy = LAUNCH.antigravity;
assert.ok(agy && typeof agy.args === "function", "antigravity has a headless launch");

const args = agy.args("hi");
assert.equal(args[0], agy.skip, "first arg is the skip-permissions flag");
assert.equal(args[args.indexOf("--output-format") + 1], "json", "--output-format is followed by json");
assert.ok(args.includes("--print-timeout"), "args carry --print-timeout");
assert.equal(args.at(-1), "--print=hi", "prompt is attached to --print as the last arg");
assert.ok(!args.includes("--print"), "no bare --print arg");
assert.ok(!args.includes("--model"), "no --model without a model option");

const withModel = agy.args("hi", { model: "X" });
assert.equal(withModel[withModel.indexOf("--model") + 1], "X", "--model is followed by the given model");
