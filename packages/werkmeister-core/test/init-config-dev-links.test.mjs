// SW-1730: `workspace init --config <file>` ignored `dev_links` and `env_vars` set only in that file, and said nothing.
// `env_vars` can hold a secret and workspace.yml is committed and pushed, so that one is refused, not copied over.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import YAML from "yaml";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const LINKS = { lib: ["/opt/built/pkg:/app/node_modules/pkg:ro"] };
const SECRET = "not-a-real-secret-value";

/** *more* is what the config file holds beyond the workspace's own workspace.yml. */
const withConfig = (more, fn) =>
  withFixtureWorkspace(async (fx) => {
    const saved = path.join(fx.workspace, ".werkmeister", "workspace.yml");
    const given = path.join(fx.root, "given.yml");
    const own = YAML.parse(fs.readFileSync(saved, "utf8"));
    fs.writeFileSync(given, YAML.stringify({ ...own, ...more }));
    const reporter = collectingReporter();
    const init = (args = {}) =>
      withReporter(reporter, () => initWorkspace(args, fx.workspace, { build: false }));
    const read = (rel) => fs.readFileSync(path.join(fx.workspace, rel), "utf8");
    await fn({ fx, saved, given, init, read, text: () => reporter.text() });
  });

test("dev_links set only in the --config file is saved, and reaches compose.yml now and on a plain rerun (SW-1730)", () =>
  withConfig({ dev_links: LINKS }, async ({ given, init, read }) => {
    const holds = () => {
      assert.deepEqual(YAML.parse(read(".werkmeister/workspace.yml")).dev_links, LINKS);
      assert.ok(read("compose.yml").includes(LINKS.lib[0]), "mounted");
    };
    await init({ config_file: given });
    holds();
    await init();
    holds();
  }));

for (const [what, more] of [
  ["without dev_links", {}],
  ["with an empty dev_links: line", { dev_links: null }],
])
  test(`a --config file ${what} leaves the workspace's own alone (SW-1730)`, () =>
    withConfig(more, async ({ saved, given, init, read }) => {
      fs.appendFileSync(saved, YAML.stringify({ dev_links: LINKS }));
      await init({ config_file: given });
      assert.deepEqual(YAML.parse(read(".werkmeister/workspace.yml")).dev_links, LINKS);
    }));

for (const how of ["--config", "WERKMEISTER_WORKSPACE_CONFIG"])
  test(`env_vars in the file ${how} names is refused, and no value reaches the workspace or the message (SW-1730)`, () =>
    withConfig({ env_vars: { API_KEY: SECRET } }, async ({ fx, given, init, text }) => {
      const before = process.env.WERKMEISTER_WORKSPACE_CONFIG;
      if (how !== "--config") process.env.WERKMEISTER_WORKSPACE_CONFIG = given;
      try {
        await assert.rejects(init(how === "--config" ? { config_file: given } : {}));
      } finally {
        if (before === undefined) delete process.env.WERKMEISTER_WORKSPACE_CONFIG;
        else process.env.WERKMEISTER_WORKSPACE_CONFIG = before;
      }
      const said = text();
      assert.ok(said.includes(given), said);
      assert.match(said, /env_vars.*secrets\.env.*workspace\.yml.*committed and pushed/s);
      assert.ok(!said.includes(SECRET), "the message shows the value");
      const files = fs
        .readdirSync(fx.workspace, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => path.join(e.parentPath, e.name));
      assert.deepEqual(
        files.filter((f) => fs.readFileSync(f, "utf8").includes(SECRET)),
        [],
      );
    }));

test("env_vars in the workspace's own workspace.yml, or empty in the file, still work (SW-1730)", () =>
  withConfig({ env_vars: {} }, async ({ saved, given, init, read }) => {
    fs.appendFileSync(saved, YAML.stringify({ env_vars: { MODE: "plain" } }));
    await init({ config_file: given });
    await init({ config_file: saved });
    await init();
    assert.deepEqual(YAML.parse(read(".werkmeister/workspace.yml")).env_vars, { MODE: "plain" });
    assert.match(read(".env"), /^MODE=plain$/m);
  }));
