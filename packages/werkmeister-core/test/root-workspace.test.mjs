// SW-1227: the root workspace's generated CLAUDE.md block. Created on a fresh home, idempotent,
// refreshed between its markers only; a hand-written file and the root's own skills are never changed.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { withSandboxHome } from "./fixtures.mjs";

const { ROOT_BEGIN, ROOT_END, renderRootBlock, syncRootWorkspace } = await import(
  "../dist/root_workspace.js"
);
const { parse } = await import("../dist/projects.js");

const PLUGIN_SKILLS = fileURLToPath(
  new URL("../../../plugins/werkmeister/skills", import.meta.url),
);
const project = (name, raw) => {
  const p = parse(name, raw);
  assert.equal(typeof p, "object", p);
  return p;
};
const ACME = project("acme", {
  tracker: { id: "github", org: "acme" },
  board: { id: 7, ready: "Ready" },
});
const ZETA = project("zeta", {
  tracker: { id: "jira", site: "zeta.atlassian.net", email: "z@zeta.dev", project: "ZT" },
  group_cap: 6,
  default: true,
});
const PROJECTS = [ACME, ZETA];

/** A fresh `<home>/features` root and the options for it. */
async function withRoot(fn) {
  return withSandboxHome(async () => {
    const root = path.join(process.env.HOME, "features");
    fs.mkdirSync(root);
    return fn(root, { root, projects: PROJECTS, pluginSkillsDir: PLUGIN_SKILLS });
  });
}
const fileRow = (steps) => steps.find((s) => s.label === "root CLAUDE.md");

test("fresh root: creates CLAUDE.md under the temp home, writes no skills, names only skills the plugin ships", () =>
  withRoot((root, o) => {
    const steps = syncRootWorkspace(false, o);
    const file = path.join(root, "CLAUDE.md");
    assert.deepEqual(fileRow(steps), {
      label: "root CLAUDE.md",
      ok: true,
      detail: `created ${file}`,
    });
    assert.ok(!path.relative(process.env.HOME, file).startsWith(".."));
    const text = fs.readFileSync(file, "utf8");
    assert.ok(text.includes(ROOT_BEGIN) && text.includes(ROOT_END));
    assert.ok(text.endsWith(`${ROOT_END}\n\n## This machine\n\n`));
    assert.equal(fs.existsSync(path.join(root, ".claude")), false);
    for (const s of ["next-wave", "triage", "check-in", "move-to-jira"])
      assert.ok(fs.existsSync(path.join(PLUGIN_SKILLS, s, "SKILL.md")), s);
    for (const [, s] of text.matchAll(/`werkmeister:([a-z-]+)`/g))
      assert.ok(fs.existsSync(path.join(PLUGIN_SKILLS, s, "SKILL.md")), `named skill ${s}`);
  }));

test("a second run is up to date and leaves the file and its mtime alone", () =>
  withRoot((root, o) => {
    syncRootWorkspace(false, o);
    const file = path.join(root, "CLAUDE.md");
    const before = [fs.readFileSync(file, "utf8"), fs.statSync(file).mtimeMs];
    assert.equal(fileRow(syncRootWorkspace(false, o)).detail, "up to date");
    assert.deepEqual([fs.readFileSync(file, "utf8"), fs.statSync(file).mtimeMs], before);
  }));

test("a hand edit outside the markers survives; one inside is replaced", () =>
  withRoot((root, o) => {
    syncRootWorkspace(false, o);
    const file = path.join(root, "CLAUDE.md");
    const edited = `${fs.readFileSync(file, "utf8").replace("# Feature workspaces", "# changed")}my notes\n`;
    fs.writeFileSync(file, edited);
    const tail = edited.slice(edited.indexOf(ROOT_END) + ROOT_END.length);

    const check = fileRow(syncRootWorkspace(true, o));
    assert.equal(check.ok, false);
    assert.equal(check.optional, true);
    assert.equal(fs.readFileSync(file, "utf8"), edited, "--check writes nothing");

    assert.equal(fileRow(syncRootWorkspace(false, o)).detail, "refreshed the generated block");
    const text = fs.readFileSync(file, "utf8");
    assert.equal(text.slice(text.indexOf(ROOT_END) + ROOT_END.length), tail);
    assert.ok(text.startsWith(renderRootBlock(PROJECTS)));
  }));

test("a hand-written file with no markers changes only with addToHandWritten, and never under --check", () =>
  withRoot((root, o) => {
    const file = path.join(root, "CLAUDE.md");
    const mine = "# my own root\n\nrules\n";
    fs.writeFileSync(file, mine);
    const mtime = fs.statSync(file).mtimeMs;
    for (const [checkOnly, add] of [
      [false, false],
      [true, false],
      [true, true],
    ]) {
      const row = fileRow(syncRootWorkspace(checkOnly, { ...o, addToHandWritten: add }));
      assert.equal(row.ok, false);
      assert.equal(row.optional, true);
      assert.match(row.detail, /has no werkmeister block: not changed/);
      assert.equal(fs.readFileSync(file, "utf8"), mine);
      assert.equal(fs.statSync(file).mtimeMs, mtime);
    }
    const row = fileRow(syncRootWorkspace(false, { ...o, addToHandWritten: true }));
    assert.equal(row.ok, true);
    assert.equal(fs.readFileSync(file, "utf8"), `${renderRootBlock(PROJECTS)}\n${mine}`);
  }));

test("broken markers are named and nothing is written", () =>
  withRoot((root, o) => {
    const file = path.join(root, "CLAUDE.md");
    for (const text of [`${ROOT_BEGIN}\nhalf\n`, `${ROOT_END}\nx\n${ROOT_BEGIN}\n`]) {
      fs.writeFileSync(file, text);
      const row = fileRow(syncRootWorkspace(false, { ...o, addToHandWritten: true }));
      assert.equal(row.ok, false);
      assert.equal(row.optional, true);
      assert.match(row.detail, /^markers broken \(.+\): fix them by hand; not changed$/);
      assert.equal(fs.readFileSync(file, "utf8"), text);
    }
  }));

test("the block holds every section, the routing rows and both wave rules", () => {
  const text = renderRootBlock(PROJECTS);
  for (const h of [
    "## On entry",
    "## Where things live",
    "## Route by what the person wants",
    "## Working the backlog",
    "## Offering choices",
    "## The one rule",
  ])
    assert.ok(text.includes(`\n${h}\n`), h);
  for (const row of [
    "the pane's **Switch**",
    "`werkmeister:workspace`",
    "`werkmeister workspace list`",
    "`werkmeister:check-in`",
    "`werkmeister:triage`",
    "`werkmeister:move-to-jira`",
    "`werkmeister issue view`",
    "`werkmeister:next-wave`",
    "`werkmeister feature up`",
    "`werkmeister:feature-test`",
    "`werkmeister:diagnose`",
  ])
    assert.ok(text.includes(row), row);
  assert.ok(text.includes("only at the start of a wave, from this root session"));
  assert.ok(text.includes("Release at the end of every wave"));
});

test("the block says where known issues are kept (SW-1557)", () => {
  assert.match(renderRootBlock(PROJECTS), /\n\| `KNOWN-ISSUES\.md` \| one-off problems/);
  assert.doesNotMatch(renderRootBlock(PROJECTS), /Known issues: Jira project/);
  assert.match(
    renderRootBlock([ACME, { ...ZETA, knownIssues: "KI" }]),
    /Triage groups of up to 6 tickets\. Known issues: Jira project `KI`\.\n/,
  );
});

test("project text comes from config alone: default first, cap and board from projects", () => {
  const text = renderRootBlock(PROJECTS);
  for (const re of [/\bSW\b/, /SW-\d/, /jory-group/, /board 1\b/, /\bJay\b/, /\b15\b/])
    assert.doesNotMatch(text, re);
  assert.ok(text.includes("### zeta (Jira ZT, zeta.atlassian.net) — default"));
  assert.ok(text.includes("`project = ZT AND statusCategory != Done ORDER BY Rank`"));
  assert.ok(text.includes("Triage groups of up to 6 tickets."));
  assert.ok(
    text.includes(
      '### acme (GitHub acme)\n\nWork it in the order of Projects board 7, ready column "Ready".',
    ),
  );
  assert.ok(text.indexOf("### zeta") < text.indexOf("### acme"));
  assert.equal(renderRootBlock(PROJECTS), renderRootBlock([ZETA, ACME]));
  const none = renderRootBlock([]);
  assert.ok(
    none.includes("No projects in config.yaml yet: add one with `werkmeister project add`."),
  );
  assert.ok(none.includes("Release at the end of every wave"));
});

test("a root hand copy of a plugin skill is reported and never removed", () =>
  withRoot((root, o) => {
    const copy = path.join(root, ".claude", "skills", "triage");
    fs.mkdirSync(copy, { recursive: true });
    fs.writeFileSync(path.join(copy, "SKILL.md"), "mine\n");
    fs.mkdirSync(path.join(root, ".claude", "skills", "my-own"));
    const rows = syncRootWorkspace(false, o).filter((s) => s.label === "root skills");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].optional, true);
    assert.match(rows[0].detail, /triage is a hand copy/);
    assert.equal(fs.readFileSync(path.join(copy, "SKILL.md"), "utf8"), "mine\n");
    assert.deepEqual(syncRootWorkspace(false, { ...o, pluginSkillsDir: null }).length, 1);
  }));

test("no root yet: nothing written", () =>
  withSandboxHome(() => {
    const root = path.join(process.env.HOME, "nope");
    assert.deepEqual(syncRootWorkspace(false, { root, projects: [] }), [
      { label: "root CLAUDE.md", ok: true, detail: `no ${root} yet` },
    ]);
    assert.equal(fs.existsSync(root), false);
  }));
