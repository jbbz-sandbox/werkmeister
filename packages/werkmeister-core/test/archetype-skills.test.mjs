// An archetype's `skills:` are bundles vendored under infra/archetype-skills/ (SW-1428) or kept in the
// organization repo (SW-1596), copied whole into the workspace's skills dir; folders the projection does
// not own are left alone.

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
    fn({ src: path.join(tmp, "src"), org: path.join(tmp, "org"), ws: path.join(tmp, "ws"), write });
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

    assert.deepEqual(writeArchetypeSkills(ws, ["alpha"], [src]), [path.join(skills, "alpha")]);
    assert.equal(fs.readFileSync(path.join(skills, "alpha", "rules", "a.md"), "utf8"), "rule a");
    assert.equal(fs.existsSync(path.join(skills, "beta")), false);

    write("src/alpha/SKILL.md", "v2");
    fs.rmSync(path.join(src, "alpha", "rules"), { recursive: true });
    write("ws/.claude/skills/alpha/stray.md", "stray");
    writeArchetypeSkills(ws, ["alpha"], [src]);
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
    writeArchetypeSkills(ws, ["alpha"], [src]);
    assert.ok(fs.existsSync(path.join(skills, "alpha", "SKILL.md")));

    assert.deepEqual(writeArchetypeSkills(ws, [], [src]), []);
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
    assert.deepEqual(writeArchetypeSkills(ws, ["alpha", "beta"], [src]), [
      path.join(skills, "beta"),
    ]);
    assert.equal(fs.readFileSync(path.join(skills, "alpha", "SKILL.md"), "utf8"), "my alpha");
    writeArchetypeSkills(ws, [], [src]);
    assert.equal(fs.readFileSync(path.join(skills, "alpha", "SKILL.md"), "utf8"), "my alpha");
    assert.equal(fs.existsSync(path.join(skills, "beta")), false);
  });
});

test("an organization skill is copied beside a built-in one, and removed once no longer named", () => {
  withDirs(({ src, org, ws, write }) => {
    write("src/alpha/SKILL.md", "built-in alpha");
    write("org/ours/SKILL.md", "ours");
    write("org/ours/rules/a.md", "rule a");
    write("org/gone/SKILL.md", "gone");
    const skills = path.join(ws, ".claude", "skills");

    assert.deepEqual(
      writeArchetypeSkills(ws, ["ours", "alpha", "gone"], [src, org]),
      ["alpha", "gone", "ours"].map((n) => path.join(skills, n)),
    );
    assert.equal(fs.readFileSync(path.join(skills, "ours", "rules", "a.md"), "utf8"), "rule a");

    // `gone` also left the organization repo, so only its marker says it is werkmeister's.
    fs.rmSync(path.join(org, "gone"), { recursive: true });
    writeArchetypeSkills(ws, ["alpha"], [src, org]);
    assert.deepEqual(fs.readdirSync(skills), ["alpha"]);
  });
});

test("a copy the person made under another name stays, though the marker came along", () => {
  withDirs(({ src, org, ws, write }) => {
    write("src/alpha/SKILL.md", "alpha");
    const skills = path.join(ws, ".claude", "skills");
    writeArchetypeSkills(ws, ["alpha"], [src, org]);
    fs.cpSync(path.join(skills, "alpha"), path.join(skills, "my-alpha"), { recursive: true });
    // A copy of one projected before SW-1596, when the marker was empty.
    write("ws/.claude/skills/old-copy/.werkmeister-archetype-skill", "");

    writeArchetypeSkills(ws, [], [src, org]);
    assert.deepEqual(fs.readdirSync(skills).sort(), ["my-alpha", "old-copy"]);
  });
});

test("a built-in bundle projected with the older, empty marker is still removed", () => {
  withDirs(({ src, org, ws, write }) => {
    write("src/alpha/SKILL.md", "alpha");
    write("ws/.claude/skills/alpha/.werkmeister-archetype-skill", "");
    writeArchetypeSkills(ws, [], [src, org]);
    assert.deepEqual(fs.readdirSync(path.join(ws, ".claude", "skills")), []);
  });
});

test("a name in both places is an error naming both, and neither is copied", () => {
  withDirs(({ src, org, ws, write }) => {
    write("src/alpha/SKILL.md", "built-in alpha");
    write("src/beta/SKILL.md", "beta");
    const alpha = path.join(ws, ".claude", "skills", "alpha", "SKILL.md");
    writeArchetypeSkills(ws, ["alpha"], [src, org]);
    write("org/alpha/SKILL.md", "organization alpha");

    assert.deepEqual(validateArchetypeSkills({ web: { skills: ["alpha", "beta"] } }, [src, org]), [
      `services.yaml: archetype 'web' lists skill 'alpha' — it is in both ${path.join(src, "alpha")} ` +
        `and ${path.join(org, "alpha")}; rename the organization's`,
    ]);
    const beta = path.join(ws, ".claude", "skills", "beta");
    assert.deepEqual(writeArchetypeSkills(ws, ["alpha", "beta"], [src, org]), [beta]);
    assert.equal(fs.readFileSync(alpha, "utf8"), "built-in alpha", "the copy it had stays");

    fs.rmSync(path.dirname(alpha), { recursive: true });
    writeArchetypeSkills(ws, ["alpha", "beta"], [src, org]);
    assert.equal(fs.existsSync(alpha), false);
  });
});

test("the person's own skill is left alone when the organization has one of that name", () => {
  withDirs(({ src, org, ws, write }) => {
    write("org/ours/SKILL.md", "organization");
    write("org/other/SKILL.md", "other");
    write("ws/.claude/skills/ours/SKILL.md", "mine");
    const skills = path.join(ws, ".claude", "skills");

    assert.deepEqual(writeArchetypeSkills(ws, ["other", "ours"], [src, org]), [
      path.join(skills, "other"),
    ]);
    assert.equal(fs.readFileSync(path.join(skills, "ours", "SKILL.md"), "utf8"), "mine");
    writeArchetypeSkills(ws, [], [src, org]);
    assert.deepEqual(fs.readdirSync(skills), ["ours"]);
  });
});

test("a werkmeister-prefixed name and a path are refused, and copy nothing", () => {
  withDirs(({ src, org, ws, write }) => {
    write("org/w9r-review/SKILL.md", "not werkmeister's");
    write("escape/SKILL.md", "outside");
    write("org/ok/SKILL.md", "ok");
    const names = ["../escape", "ok", "w9r-review"];

    const errors = validateArchetypeSkills({ web: { skills: names } }, [src, org]);
    assert.equal(errors.length, 2);
    assert.match(errors[0], /'\.\.\/escape' — no /);
    assert.match(errors[1], /'w9r-review' — names starting w9r- or sb- are werkmeister's own/);
    const skills = path.join(ws, ".claude", "skills");
    assert.deepEqual(writeArchetypeSkills(ws, names, [src, org]), [path.join(skills, "ok")]);
    assert.deepEqual(fs.readdirSync(skills), ["ok"]);
    assert.deepEqual(fs.readdirSync(path.dirname(skills)), ["skills"]);
  });
});

test("validateArchetypeSkills names both places it looked for a missing skill", () => {
  withDirs(({ src, org, write }) => {
    write("src/alpha/SKILL.md", "alpha");
    assert.deepEqual(
      validateArchetypeSkills({ web: { skills: ["alpha", "ghost"] }, api: {} }, [src, org]),
      [
        `services.yaml: archetype 'web' lists skill 'ghost' — no ${path.join(src, "ghost", "SKILL.md")} ` +
          `or ${path.join(org, "ghost", "SKILL.md")}`,
      ],
    );
  });
});

test("every default archetype skill is vendored, under its own name", () => {
  // Built-ins only: the default would read the machine's config for the organization's folder.
  assert.deepEqual(
    validateArchetypeSkills(REGISTRY_DEFAULTS.archetypes, [archetypeSkillsSourceDir()]),
    [],
  );
  const skill = fs.readFileSync(
    path.join(archetypeSkillsSourceDir(), "vercel-react-best-practices", "SKILL.md"),
    "utf8",
  );
  assert.match(skill, /^name: vercel-react-best-practices$/m);
});
