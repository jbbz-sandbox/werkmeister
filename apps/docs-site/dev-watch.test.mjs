// SW-1565: the dev server's root is the whole repo, so a build beside it made it reload every generated
// page; it grew to ~900 MiB in one build and the two together outran the container's memory.

import assert from "node:assert/strict";
import { matchesGlob } from "node:path";
import { test } from "node:test";

import config, { PAGES } from "./.vitepress/config.mjs";

const ignored = config.vite.server.watch?.ignored ?? [];
const watched = (file) => !ignored.some((glob) => matchesGlob(`/app/${file}`, glob));

test("the dev server ignores what a build writes (SW-1565)", () => {
  for (const file of [
    "apps/docs-site/dist/docs/overview.html",
    "apps/docs-site/dist/sdk/interfaces/Started.html",
    "apps/docs-site/sdk/interfaces/Started.md",
    "apps/docs-site/sdk/typedoc-sidebar.json",
    "apps/cli/dist/mcp-app.html",
    "apps/docs-site/coverage/lcov-report/index.html",
  ])
    assert.ok(!watched(file), file);
});

test("the dev server still watches every page a person writes (SW-1565)", () => {
  const pages = PAGES.filter((p) => !p.startsWith("apps/docs-site/sdk/"));
  assert.ok(pages.includes("docs/overview.md"));
  for (const file of [...pages, "apps/docs-site/.vitepress/config.mjs"])
    assert.ok(watched(file), file);
});
