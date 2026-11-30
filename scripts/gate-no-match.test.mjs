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

// SW-1324: a file whose hooks break under a name filter (SW-816) hung CI's core-test step after the gate passed.
test("the gate's werkmeister-core row runs core's test:no-match after the build", () => {
  const yaml = readFileSync(join(root, ".werkmeister/services.yaml"), "utf8");
  // shortcut: the entry runs from `  werkmeister-core:` to the next two-space key; a YAML parser if it moves.
  const entry = yaml.split(/^ {2}werkmeister-core:$/m)[1]?.split(/^ {2}\S/m)[0] ?? "";
  const row = entry.match(/^ {4}test: "(.*)"$/m)?.[1] ?? "";
  assert.match(row, /^pnpm turbo run .*\bwerkmeister-core#test:no-match\b.* --continue\b/, row);
  assert.ok(turboTasks["test:no-match"]?.dependsOn?.includes("build"), "turbo.json: test:no-match");
});
