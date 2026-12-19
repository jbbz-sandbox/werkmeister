import assert from "node:assert/strict";
import { test } from "node:test";
import { PAGES } from "./.vitepress/config.mjs";
import { ANCHORS, REDIRECTS, redirectHtml, writeRedirects } from "./redirects.mjs";
import { contentLinks } from "./site-graph.mjs";
import { slug } from "./slug.mjs";

test("a stub refreshes to its target and names it canonical", () => {
  const html = redirectHtml("/docs/surfaces/");
  assert.ok(html.includes("url=/docs/surfaces/"));
  assert.ok(html.includes('rel="canonical" href="/docs/surfaces/"'));
});

test("a stub sends an old section anchor to the page that section became", () => {
  const html = redirectHtml("/docs/surfaces/", { "vs-code-extension": "/docs/surfaces/vscode" });
  assert.ok(html.includes('"vs-code-extension":"/docs/surfaces/vscode"'));
});

test("writeRedirects writes one stub per old route under outDir", () => {
  const calls = [];
  writeRedirects("dist", { "/docs/uis": "/docs/surfaces/" }, {}, (p, h) => calls.push([p, h]));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "dist/docs/uis.html");
});

test("a redirect never shadows a live page", () => {
  for (const from of Object.keys(REDIRECTS))
    assert.ok(!PAGES.includes(contentLinks(`[x](${from})`, "x.md")[0]), from);
});

test("every redirect lands on a live page or a GitHub URL", () => {
  const targets = [
    ...Object.values(REDIRECTS),
    ...Object.values(ANCHORS).flatMap((a) => Object.values(a)),
  ];
  for (const to of targets)
    assert.ok(
      to.startsWith("https://") || PAGES.includes(contentLinks(`[x](${to})`, "x.md")[0]),
      to,
    );
});

test("the old UIs anchors are the slugs of its old section headings", () => {
  const headings = [
    "Workspaces dashboard",
    "Claude Code workspaces pane",
    "VS Code extension",
    "MCP App UIs in Claude Desktop",
    "Retaking the screenshots",
  ];
  assert.deepEqual(Object.keys(ANCHORS["/docs/uis"]), headings.map(slug));
});
