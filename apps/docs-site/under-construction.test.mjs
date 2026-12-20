import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { showsBarricade } from "./under-construction.mjs";

test("an approved page shows no barricade", () => {
  assert.equal(showsBarricade({ approved: true }), false);
});

test("a page not approved keeps the barricade, and only boolean true approves", () => {
  assert.equal(showsBarricade({}), true);
  assert.equal(showsBarricade({ approved: false }), true);
  assert.equal(showsBarricade({ approved: "true" }), true);
});

test("the home page never shows the barricade", () => {
  assert.equal(showsBarricade({ layout: "home" }), false);
  assert.equal(showsBarricade({ layout: "home", approved: false }), false);
});

test("the barricade component uses this rule, not its own copy", () => {
  const vue = readFileSync(
    join(import.meta.dirname, ".vitepress/theme/UnderConstruction.vue"),
    "utf8",
  );
  assert.match(vue, /import \{ showsBarricade \} from "\.\.\/\.\.\/under-construction\.mjs";/);
  assert.doesNotMatch(vue, /layout !== "home"/);
});
