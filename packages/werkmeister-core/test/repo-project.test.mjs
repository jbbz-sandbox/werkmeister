// SW-925: a workspace no issue ref or --project decides records the project its repos are mapped to
// (`repos:` on a project in config.yaml); repos mapped to two projects fail; no mapping changes nothing.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { collectingReporter, withReporter } from "../dist/reporter.js";
import { provisionWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

const yaml = (await import("yaml")).default;

pinWerkmeisterRoot();

/** Appends projects under the fixture's `projects:` (its last block), mapping repos as given. */
function mapRepos(fx, projects) {
  const file = fx.env.WERKMEISTER_CONFIG_FILE;
  const blocks = Object.entries(projects).map(
    ([name, repos]) =>
      `  ${name}:\n    tracker: { id: github, org: ${name} }\n${repos.length ? `    repos: [${repos.join(", ")}]\n` : ""}`,
  );
  fs.appendFileSync(file, blocks.join(""));
}

async function create(fx, inputs) {
  const reporter = collectingReporter();
  const dir = await withReporter(reporter, () => provisionWorkspace(inputs, { build: false }));
  // The record lands in the fixture's temp root, never the real ~/.werkmeister.
  assert.ok(dir.startsWith(fx.root), dir);
  return {
    yml: yaml.parse(fs.readFileSync(path.join(dir, ".werkmeister", "workspace.yml"), "utf8")),
    out: reporter.text(),
  };
}

test("a repo mapped to a project that is not the default: the workspace records it", () =>
  withFixtureWorkspace(async (fx) => {
    mapRepos(fx, { ps: ["app"], main: [] });
    const { yml, out } = await create(fx, { feature: "mapped", repos: "app" });
    assert.equal(yml.project, "ps");
    assert.match(out, /Project: ps \(mapped from the repos\)/);
  }));

test("repos mapped to two projects fail, naming each, and make no workspace", () =>
  withFixtureWorkspace(
    async (fx) => {
      mapRepos(fx, { ps: ["app"], main: ["lib"] });
      await assert.rejects(
        withReporter(collectingReporter(), () =>
          provisionWorkspace({ feature: "split", repos: "app,lib" }, { build: false }),
        ),
        /repos map to more than one project \(app → ps, lib → main\); pass --project <name>/,
      );
      assert.ok(!fs.existsSync(path.join(fx.root, "ws", "split")));
    },
    { repos: [{ name: "app" }, { name: "lib" }] },
  ));

test("no mapping: no project is recorded, as before (the default applies)", () =>
  withFixtureWorkspace(async (fx) => {
    mapRepos(fx, { ps: [] });
    const { yml } = await create(fx, { feature: "plain", repos: "app" });
    assert.equal(yml.project, undefined);
  }));

test("--project still decides over the mapping", () =>
  withFixtureWorkspace(async (fx) => {
    mapRepos(fx, { ps: ["app"], main: [] });
    const { yml } = await create(fx, { feature: "named", repos: "app", project: "main" });
    assert.equal(yml.project, "main");
  }));
