import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import config from "./.vitepress/config.mjs";

const ROOT = join(import.meta.dirname, "../..");
const landing = readFileSync(join(import.meta.dirname, "index.md"), "utf8");
const tagline = JSON.parse(landing.match(/^ {2}tagline: (".*")$/m)[1]);

test("the site description is the hero tagline", () => {
  assert.equal(config.description, tagline);
});

test("the hero headline says foreman and the slogan opens the tagline (SW-1513)", () => {
  assert.equal(landing.match(/^ {2}text: (.*)$/m)[1], "A foreman for coding agents");
  assert.ok(tagline.startsWith("Autonomous where it can be, human where it must be. "));
});

test("the hero tagline names the parts (SW-590)", () => {
  for (const part of [
    "Claude Code",
    "OpenCode",
    "Codex",
    "OCI",
    "git worktree",
    "Jira",
    "GitHub Issues",
  ]) {
    assert.ok(tagline.includes(part), part);
  }
});

test("the seven pillar cards, in order, each end with one concrete line and link to their page", () => {
  const titles = [...landing.matchAll(/^ {2}- title: (.*)$/gm)].map((m) => m[1]);
  assert.deepEqual(titles, [
    "Human-in-the-loop gates",
    "Agent workflows",
    "The right setup for every task",
    "SDLC management",
    "Metrics and self-improvement loops",
    "Resource and container management",
    "Extensibility",
  ]);
  const details = landing.match(/^ {4}details: .*$/gm);
  assert.equal(details.length, 7);
  for (const d of details) assert.match(d, /<br>/);
  assert.equal(landing.match(/^ {4}link: \/docs\/.*$/gm).length, 7);
  assert.match(details.at(-1), /details: Use the tools you already have\./);
});

test("the dictionary entry is on the Why page, under the foreman paragraph, not the home page", () => {
  assert.doesNotMatch(landing, /senses:/);
  const why = readFileSync(join(ROOT, "docs/why.md"), "utf8");
  assert.match(why, /^dict:$/m);
  assert.match(
    why,
    /The foreman walks the floor[\s\S]*?unread\. That\nis how the quality stays high\.\n\n<DictHero \/>\n/,
  );
});

test("a placeholder page holds its one line, the coming-soon line and a Related list", () => {
  for (const f of [
    "docs/pillars/gates.md",
    "docs/pillars/sdlc.md",
    "docs/pillars/metrics.md",
    "docs/extend/container-manager.md",
    "docs/extend/browser.md",
  ]) {
    const text = readFileSync(join(ROOT, f), "utf8");
    assert.match(text, /^# .+\n\n.+\n\nMore on this is coming\.\n\n## Related\n\n- \[/m, f);
  }
});

test("why.md has no note-to-self in § The name", () => {
  assert.doesNotMatch(readFileSync(join(ROOT, "docs/why.md"), "utf8"), /Not part of the story/);
});
