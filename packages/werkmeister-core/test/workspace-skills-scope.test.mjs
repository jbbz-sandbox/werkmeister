// A standard that is not projected cannot be loaded — the same "cannot
// misbehave" logic as the subagent tool gates, applied to the skill set.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { renderWorkspaceSkills } from "../dist/workspace_skills.js";
import { pinWerkmeisterRoot } from "./fixtures.mjs";

pinWerkmeisterRoot();

const MODULE = (domain) =>
  `---\ndomain: ${domain}\nsummary: ${domain} rules\napplies_to:\n  - '**/*.ts'\n---\n\n# ${domain}\n`;

function withTree(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-scope-"));
  try {
    for (const d of ["alpha", "beta"]) fs.writeFileSync(path.join(dir, `${d}.md`), MODULE(d));
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("no active list projects every standard", () => {
  withTree((dir) => {
    const names = Object.keys(renderWorkspaceSkills(dir, null, null));
    assert.ok(names.includes("w9r-alpha-standard"));
    assert.ok(names.includes("w9r-beta-standard"));
  });
});

test("an active list keeps only those standards and every entry skill", () => {
  withTree((dir) => {
    const names = Object.keys(renderWorkspaceSkills(dir, null, ["alpha"]));
    assert.ok(names.includes("w9r-alpha-standard"));
    assert.ok(!names.includes("w9r-beta-standard"));
    assert.ok(names.includes("w9r-implement"), "entry skills are never filtered");
  });
});

test("the vendored ponytail skills project into every workspace, with their MIT notice", () => {
  withTree((dir) => {
    const skills = renderWorkspaceSkills(dir, null, ["alpha"]);
    for (const name of ["w9r-ponytail", "w9r-ponytail-review"]) {
      const body = skills[name]?.["SKILL.md"];
      assert.ok(body, `${name} is projected`);
      assert.match(body, new RegExp(`^---\\nname: ${name}\\n`));
      assert.ok(body.includes("Copyright (c) 2026 DietrichGebert"), `${name} keeps the notice`);
      // MIT wants the permission text in every copy, and only the bundle reaches a workspace.
      assert.match(
        skills[name].LICENSE ?? "",
        /Permission is hereby granted/,
        `${name} carries LICENSE`,
      );
      assert.ok(
        body.includes("96608e078b2d5ea607c5c3b8b5a54d1c1fba6846"),
        `${name} names the commit`,
      );
      // A command starts a word; the upstream URL's /ponytail does not.
      assert.doesNotMatch(body, /(^|[\s`(])\/ponytail/m, `${name} names no plugin command`);
    }
  });
});
