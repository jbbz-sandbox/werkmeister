import assert from "node:assert/strict";
import { test } from "node:test";
import { contentLinks, unreachable } from "./site-graph.mjs";

test("contentLinks resolves relative links and site routes, dropping the hash", () => {
  assert.deepEqual(
    contentLinks("[a](quick-start.md#x) [b](/docs/why) [c](/docs/tasks/)", "docs/overview.md"),
    ["docs/quick-start.md", "docs/why.md", "docs/tasks/index.md"],
  );
  assert.deepEqual(contentLinks("[u](../configuration.md)", "docs/extend/index.md"), [
    "docs/configuration.md",
  ]);
});

test("contentLinks maps / to the landing page", () => {
  assert.deepEqual(contentLinks("[h](/)", "docs/x.md"), ["apps/docs-site/index.md"]);
});

test("contentLinks skips external links, the SDK and pure anchors", () => {
  assert.deepEqual(contentLinks("[e](https://x.io) [s](/sdk/) [h](#top)", "docs/x.md"), []);
});

test("a link in a code fence, an HTML comment or inline code is not a link", () => {
  assert.deepEqual(contentLinks("```\n[f](a.md)\n```\n<!-- [c](b.md) -->", "docs/x.md"), []);
  assert.deepEqual(contentLinks("see `[x](a.md)` here", "docs/x.md"), []);
});

test("contentLinks lists each target once", () => {
  assert.deepEqual(contentLinks("[a](b.md) [again](b.md#y)", "docs/x.md"), ["docs/b.md"]);
});

test("unreachable names the pages no content link reaches from the start", () => {
  const links = { "s.md": "[a](a.md)", "a.md": "[b](b.md)", "b.md": "", "c.md": "[a](a.md)" };
  assert.deepEqual(
    unreachable(["s.md", "a.md", "b.md", "c.md"], "s.md", (p) => links[p]),
    ["c.md"],
  );
  assert.deepEqual(
    unreachable(["s.md", "a.md", "b.md"], "s.md", (p) => links[p]),
    [],
  );
});
