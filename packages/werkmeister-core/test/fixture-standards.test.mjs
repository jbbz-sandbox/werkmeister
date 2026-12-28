// SW-1629: a fixture runs against an organization folder, through `overrides.standards_dir` and nothing else there.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { loadConfig } from "../dist/config.js";
import { fixturePreset } from "../dist/fixture_workspace.js";
import { graduateNote } from "../dist/graduate.js";
import { parseNote } from "../dist/notes.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const standardsDir = () => loadConfig().overrides.standards_dir;
const withDir = (standards_dir) => ({ overrides: { standards_dir } });

test("overrides takes standards_dir alone, a path inside the fixture", () => {
  for (const [overrides, message] of [
    [{ workspace_repo: "me/real" }, /may not set overrides\.workspace_repo: only overrides\.stand/],
    [{ standards_dir: "{{home}}/x", ports_yaml: "/p" }, /may not set overrides\.ports_yaml: only/],
    [{}, /may not set overrides: only overrides\.standards_dir/],
    ["x", /may not set overrides: only overrides\.standards_dir/],
    [{ standards_dir: ["x"] }, /overrides\.standards_dir: a folder/],
    [{ standards_dir: os.homedir() }, /is outside the fixture/],
    [{ standards_dir: "relative" }, /is outside the fixture/],
    [{ standards_dir: "{{home}}/../../x" }, /is outside the fixture/],
    [{ standards_dir: "{{home}}/../../fixture-x" }, /is outside the fixture/],
  ])
    assert.throws(() => fixturePreset({ config: { overrides } }), message);
});

test("a placeholder path lands in config.yaml beside the fixture's own overrides", () =>
  withFixtureWorkspace(
    (fx) => {
      assert.equal(standardsDir(), path.join(fx.root, "repos", "app"));
      assert.equal(loadConfig().overrides.workspace_repo, "o/ws");
      assert.equal(loadConfig().budget.host_load, 0.01);
    },
    { config: { ...withDir("{{repos_root}}/app"), budget: { host_load: 0.01 } } },
  ));

const STANDARD = (domain) =>
  `---\ndomain: ${domain}\nuniversal: 1\nsummary: s\n---\n\n## Rules\n\n- a\n\n## Don't\n\n- b\n`;

// Both paths below climb out of their folder but stay under the test's own temp folder.
test("a standard's domain cannot place its skill outside the workspace", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fixture-domain-"));
  try {
    fs.writeFileSync(path.join(dir, "house.md"), STANDARD("house"));
    fs.writeFileSync(path.join(dir, "evil.md"), STANDARD("x/../../../../escaped"));
    await withFixtureWorkspace(
      async (fx) => {
        await withReporter(collectingReporter(), () =>
          initWorkspace({}, fx.workspace, { build: false }),
        );
        const skills = path.join(fx.workspace, ".claude", "skills");
        assert.ok(fs.existsSync(path.join(skills, "w9r-house-standard", "SKILL.md")));
        assert.equal(fs.existsSync(path.join(fx.root, "ws", "escaped-standard")), false);
      },
      { config: withDir(dir), standards: { dir } },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("notes graduate's slug cannot place its file outside the standards folder", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fixture-slug-"));
  try {
    const standardsDir = path.join(tmp, "a", "standards");
    fs.mkdirSync(standardsDir, { recursive: true });
    fs.writeFileSync(path.join(standardsDir, "house.md"), STANDARD("house"));
    const file = path.join(tmp, "ws", ".werkmeister", "notes", "001-decision-pick.md");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "---\ntype: decision\nstatus: open\n---\n\npick\n");
    const graduate = (slug) =>
      graduateNote(path.join(tmp, "ws"), parseNote(file), {
        ...{ domain: "house", kind: "example", slug, standardsDir },
      });
    assert.throws(() => graduate("../../escaped"), /slug/);
    assert.equal(fs.existsSync(path.join(tmp, "a", "escaped.md")), false);
    assert.ok(graduate("fine").scaffold_path.startsWith(standardsDir + path.sep));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a given folder is copied in: only what keep takes, and a write there leaves the original", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fixture-standards-"));
  try {
    fs.writeFileSync(path.join(dir, "house.md"), "original");
    fs.writeFileSync(path.join(dir, "secret"), "s");
    await withFixtureWorkspace(
      (fx) => {
        assert.equal(standardsDir(), path.join(fx.root, "standards"));
        assert.deepEqual(fs.readdirSync(standardsDir()), ["house.md"]);
        fs.writeFileSync(path.join(standardsDir(), "house.md"), "changed");
      },
      { config: withDir(dir), standards: { dir, keep: (f) => path.basename(f) !== "secret" } },
    );
    assert.equal(fs.readFileSync(path.join(dir, "house.md"), "utf8"), "original");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
