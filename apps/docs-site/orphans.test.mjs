import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PAGES } from "./.vitepress/config.mjs";
import { unreachable } from "./site-graph.mjs";

const ROOT = join(import.meta.dirname, "../..");

// The nav and sidebar don't count: a reader following page content must reach every page.
test("every site page is reachable from the home page through content links", () => {
  const pages = PAGES.filter((f) => !f.startsWith("apps/docs-site/sdk/"));
  const orphans = unreachable(pages, "apps/docs-site/index.md", (rel) =>
    readFileSync(join(ROOT, rel), "utf8"),
  );
  assert.deepEqual(
    orphans,
    [],
    `no content link reaches ${orphans.join(", ")}: link it from its section's index page`,
  );
});
