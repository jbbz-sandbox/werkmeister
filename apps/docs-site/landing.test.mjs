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

test("each page that was a placeholder keeps its approved lead and has content under it", () => {
  const leads = {
    "docs/pillars/gates.md":
      "Agents run on their own and stop at a gate where the call is a person's: what to build, whether it's right, and when it ships.",
    "docs/pillars/sdlc.md":
      "Each ticket goes from the tracker to a shipped PR, and its issue moves with it: In Progress, In Review, Done.",
    "docs/pillars/metrics.md":
      "Werkmeister records each run's timings and errors, so you can see where the time went and change what wasted it.",
    "docs/extend/container-manager.md":
      "Workspaces run in the OCI container manager you already use; Werkmeister drives it and doesn't replace it.",
    "docs/extend/browser.md":
      "Open any workspace in the browser you already use: a cookie picks which workspace's containers answer.",
  };
  for (const [f, lead] of Object.entries(leads)) {
    const [title, first, next] = readFileSync(join(ROOT, f), "utf8").split("\n\n");
    assert.match(title, /^# /, f);
    assert.equal(first, lead, f);
    assert.match(next, /^## (?!Related)/, f);
  }
});

test("why.md has no note-to-self in § The name", () => {
  assert.doesNotMatch(readFileSync(join(ROOT, "docs/why.md"), "utf8"), /Not part of the story/);
});
