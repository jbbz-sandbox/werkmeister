import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import config, { GROUPS } from "./.vitepress/config.mjs";

const { nav, sidebar: sidebars, footer } = config.themeConfig;
const sidebar = sidebars["/"].slice(0, -1); // the last group is the SDK link
const links = (groups) => groups.flatMap((g) => g.items.map((i) => i.link));

test("the nav is the six reader-task sections, in order", () => {
  assert.deepEqual(
    nav.map((g) => g.text),
    ["Get started", "Use it", "Control surfaces", "Configure", "Extend", "Reference"],
  );
});

test("nav has one dropdown per sidebar group, reaching every sidebar page once", () => {
  assert.deepEqual(
    nav.map((g) => g.text),
    sidebar.map((g) => g.text),
  );
  assert.deepEqual(links(nav), links(sidebar));
  assert.equal(new Set(links(nav)).size, links(nav).length);
});

test("a section index page links as its folder", () => {
  assert.ok(links(nav).includes("/docs/surfaces/"));
  assert.ok(!links(nav).some((l) => l.endsWith("/index")));
});

test("Control surfaces ends with the SDK surface page", () => {
  assert.deepEqual(nav.find((g) => g.text === "Control surfaces").items.at(-1), {
    text: "SDK",
    link: "/docs/surfaces/sdk",
  });
  assert.equal(sidebars["/sdk/"][0].link, "/sdk/");
});

test("the SDK reference is linked outside the top bar: docs sidebar and landing page (SW-726)", () => {
  assert.deepEqual(sidebars["/"].at(-1).items, [{ text: "SDK reference", link: "/sdk/" }]);
  assert.match(
    readFileSync(new URL("./index.md", import.meta.url), "utf8"),
    /^ {6}link: \/sdk\/$/m,
  );
});

test("contributor pages and the retired pages are not in the nav", () => {
  const files = GROUPS.flatMap(([, items]) => items.map(([, f]) => f));
  for (const f of [
    "docs/contributing.md",
    "docs/coverage.md",
    "docs/uis.md",
    "docs/users-guide.md",
  ])
    assert.ok(!files.includes(f), f);
});

test("the footer links Contributing on GitHub and Third-party software", () => {
  assert.match(
    footer.message,
    /href="https:\/\/github\.com\/[^"]+\/docs\/contributing\.md">Contributing</,
  );
  assert.match(footer.message, /href="\/docs\/third-party">Third-party software</);
});
