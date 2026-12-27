import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..");
// shortcut: strips whole-line `//` comments only, as tsbuildinfo-outputs.test.mjs does.
const turboTasks = JSON.parse(
  readFileSync(join(root, "turbo.json"), "utf8")
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("//"))
    .join("\n"),
).tasks;

const yaml = readFileSync(join(root, ".werkmeister/services.yaml"), "utf8");
// shortcut: the entry runs from `  werkmeister-core:` to the next two-space key; a YAML parser if it moves.
const entry = yaml.split(/^ {2}werkmeister-core:$/m)[1]?.split(/^ {2}\S/m)[0] ?? "";
const row = entry.match(/^ {4}test: "(.*)"$/m)?.[1] ?? "";

// SW-1324: a file whose hooks break under a name filter (SW-816) hung CI's core-test step after the gate passed.
test("the gate's werkmeister-core row runs core's test:no-match after the build", () => {
  assert.match(row, /^pnpm turbo run .*\bwerkmeister-core#test:no-match\b.* --continue\b/, row);
  assert.ok(turboTasks["test:no-match"]?.dependsOn?.includes("build"), "turbo.json: test:no-match");
});

// SW-1591: beside the core and CLI suites the plugin's real-time tests ran 6 to 10 times slower, and one passed its 30 s limit.
test("the gate's werkmeister-core row runs the plugin suite in a turbo run of its own, before the others", () => {
  const [first, ...rest] = row.split(" && ");
  assert.equal(first, "pnpm turbo run werkmeister-plugin#test --filter=werkmeister-plugin");
  assert.equal(rest.length, 1, row);
  assert.doesNotMatch(rest[0], /werkmeister-plugin#test|\btest\b(?!:)/);
});
