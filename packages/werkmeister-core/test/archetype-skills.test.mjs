// SW-1428: an archetype's `skills:` are vendored bundles under infra/archetype-skills/, copied whole
// into the workspace's skills dir; folders the projection does not own are left alone.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { REGISTRY_DEFAULTS } from "../dist/scaffold.js";
import {
  archetypeSkillsSourceDir,
  validateArchetypeSkills,
  writeArchetypeSkills,
} from "../dist/workspace_skills.js";
import { pinWerkmeisterRoot } from "./fixtures.mjs";

pinWerkmeisterRoot();

function withDirs(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "archetype-skills-"));
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    fs.writeFileSync(path.join(tmp, rel), text);
  };
  try {
    fn({ src: path.join(tmp, "src"), ws: path.join(tmp, "ws"), tmp, write });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test("writes a wanted bundle whole and replaces it when the source changes", () => {
  withDirs(({ src, ws, write }) => {
    write("src/alpha/SKILL.md", "v1");
    write("src/alpha/rules/a.md", "rule a");
    write("src/beta/SKILL.md", "beta");
    const skills = path.join(ws, ".claude", "skills");

    assert.deepEqual(writeArchetypeSkills(ws, ["alpha"], src), [path.join(skills, "alpha")]);
    assert.equal(fs.readFileSync(path.join(skills, "alpha", "rules", "a.md"), "utf8"), "rule a");
    assert.equal(fs.existsSync(path.join(skills, "beta")), false);

    write("src/alpha/SKILL.md", "v2");
    fs.rmSync(path.join(src, "alpha", "rules"), { recursive: true });
    write("ws/.claude/skills/alpha/stray.md", "stray");
    writeArchetypeSkills(ws, ["alpha"], src);
    assert.equal(fs.readFileSync(path.join(skills, "alpha", "SKILL.md"), "utf8"), "v2");
    assert.equal(fs.existsSync(path.join(skills, "alpha", "rules")), false);
    assert.equal(fs.existsSync(path.join(skills, "alpha", "stray.md")), false);
  });
});

test("removes a bundle no longer wanted and leaves folders it does not own", () => {
  withDirs(({ src, ws, write }) => {
    write("src/alpha/SKILL.md", "alpha");
    write("ws/.claude/skills/my-skill/SKILL.md", "mine");
    write("ws/.claude/skills/w9r-x/SKILL.md", "w9r");
    const skills = path.join(ws, ".claude", "skills");
    writeArchetypeSkills(ws, ["alpha"], src);
    assert.ok(fs.existsSync(path.join(skills, "alpha", "SKILL.md")));

    assert.deepEqual(writeArchetypeSkills(ws, [], src), []);
    assert.equal(fs.existsSync(path.join(skills, "alpha")), false);
    assert.equal(fs.readFileSync(path.join(skills, "my-skill", "SKILL.md"), "utf8"), "mine");
    assert.equal(fs.readFileSync(path.join(skills, "w9r-x", "SKILL.md"), "utf8"), "w9r");
  });
});

test("a same-named skill the person installed is neither replaced nor removed", () => {
  withDirs(({ src, ws, write }) => {
    write("src/alpha/SKILL.md", "vendored alpha");
    write("src/beta/SKILL.md", "vendored beta");
    write("ws/.claude/skills/alpha/SKILL.md", "my alpha");
    const skills = path.join(ws, ".claude", "skills");

    // beta is written in the same run, so the projection did run past alpha.
    assert.deepEqual(writeArchetypeSkills(ws, ["alpha", "beta"], src), [path.join(skills, "beta")]);
    assert.equal(fs.readFileSync(path.join(skills, "alpha", "SKILL.md"), "utf8"), "my alpha");
    writeArchetypeSkills(ws, [], src);
    assert.equal(fs.readFileSync(path.join(skills, "alpha", "SKILL.md"), "utf8"), "my alpha");
    assert.equal(fs.existsSync(path.join(skills, "beta")), false);
  });
});

test("validateArchetypeSkills names a skill with no bundle", () => {
  withDirs(({ src, write }) => {
    write("src/alpha/SKILL.md", "alpha");
    assert.deepEqual(
      validateArchetypeSkills({ web: { skills: ["alpha", "ghost"] }, api: {} }, src),
      [
        "services.yaml: archetype 'web' lists skill 'ghost' — no infra/archetype-skills/ghost/SKILL.md",
      ],
    );
  });
});

test("every default archetype skill is vendored, under its own name", () => {
  assert.deepEqual(validateArchetypeSkills(REGISTRY_DEFAULTS.archetypes), []);
  const skill = fs.readFileSync(
    path.join(archetypeSkillsSourceDir(), "vercel-react-best-practices", "SKILL.md"),
    "utf8",
  );
  assert.match(skill, /^name: vercel-react-best-practices$/m);
});
