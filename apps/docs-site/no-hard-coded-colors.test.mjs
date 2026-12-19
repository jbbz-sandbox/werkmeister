import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "../..");
// The theme and the drawings; the token values themselves live in docs/design/site-theme/, outside this list.
const FILES = [
  ...globSync("apps/docs-site/.vitepress/theme/**/*.{vue,css,mjs}", { cwd: ROOT }),
  "docs/design/site-redesign/Werkmeister/workbench.js",
];
const COLOUR = /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i;
const uncommented = (text) => text.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|^\s*\/\/.*$/gm, "");

test("the theme and its drawings name every colour through a token (SW-1500)", () => {
  assert.ok(
    FILES.some((f) => f.endsWith("CraneHero.vue")),
    FILES.join(", "),
  );
  const hits = FILES.flatMap((f) =>
    uncommented(readFileSync(join(ROOT, f), "utf8"))
      .split("\n")
      .filter((line) => COLOUR.test(line))
      .map((line) => `${f}: ${line.trim()}`),
  );
  assert.deepEqual(hits, []);
});
