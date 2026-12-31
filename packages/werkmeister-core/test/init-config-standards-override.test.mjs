// SW-1711: a `standards_override` set only in the file passed to `workspace init --config` holds after init.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import YAML from "yaml";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const OVERRIDE = { add: ["extra"], remove: ["house"] };

/** A fixture workspace over an organization folder where `house` applies to every workspace and `extra` to none. */
const withStandards = (strategy, fn) =>
  withFixtureWorkspace(
    async (fx) => {
      const std = path.join(fx.root, "org");
      for (const [name, more] of [
        ["house", "universal: 1\n"],
        ["extra", ""],
      ]) {
        fs.mkdirSync(path.join(std, name), { recursive: true });
        fs.writeFileSync(
          path.join(std, name, "STANDARD.md"),
          `---\ndomain: ${name}\n${more}applies_to: ["**/*.${name}"]\nsummary: ${name}\n---\n\n# ${name}\n`,
        );
      }
      const config = YAML.parse(fs.readFileSync(fx.configFile, "utf8"));
      config.overrides.standards_dir = std;
      fs.writeFileSync(fx.configFile, YAML.stringify(config));
      const saved = path.join(fx.workspace, ".werkmeister", "workspace.yml");
      const given = path.join(fx.root, "given.yml");
      fs.writeFileSync(
        given,
        YAML.stringify({
          ...YAML.parse(fs.readFileSync(saved, "utf8")),
          standards_override: OVERRIDE,
        }),
      );
      const init = (args = {}) =>
        withReporter(collectingReporter(), () =>
          initWorkspace(args, fx.workspace, { build: false }),
        );
      const read = (rel) => fs.readFileSync(path.join(fx.workspace, rel), "utf8");
      await fn({
        given,
        init,
        override: () => YAML.parse(fs.readFileSync(saved, "utf8")).standards_override,
        domains: () => Object.keys(JSON.parse(read(".werkmeister/standards.json")).domains),
        read,
        check: () =>
          withReporter(collectingReporter(), () => strategyById(strategy).check(fx.workspace)),
      });
    },
    { workspace: { context_strategy: strategy } },
  );

test("init --config saves the file's override, and check, the gate manifest and a plain rerun keep it (SW-1711)", async () => {
  await withStandards("icm", async ({ given, init, override, domains, read, check }) => {
    const holds = () => {
      assert.deepEqual(override(), OVERRIDE);
      assert.deepEqual(domains(), ["extra"]);
      const table = read("_shared/standards.md");
      assert.match(table, /^\| extra \|/m);
      assert.doesNotMatch(table, /^\| house \|/m);
      assert.deepEqual(check(), []);
    };
    await init({ config_file: given });
    holds();
    await init();
    holds();
  });
});

test("a jit workspace keeps the override the same way (SW-1711)", async () => {
  await withStandards("jit", async ({ given, init, override, domains, check }) => {
    await init({ config_file: given });
    assert.deepEqual(override(), OVERRIDE);
    assert.deepEqual(domains(), ["extra"]);
    assert.deepEqual(check(), []);
  });
});

test("a file named by WERKMEISTER_WORKSPACE_CONFIG for one init is saved too (SW-1711)", async () => {
  await withStandards("icm", async ({ given, init, override, check }) => {
    process.env.WERKMEISTER_WORKSPACE_CONFIG = given;
    await init();
    process.env.WERKMEISTER_WORKSPACE_CONFIG = "";
    assert.deepEqual(override(), OVERRIDE);
    assert.deepEqual(check(), []);
  });
});

test("a --config file without the key leaves the workspace's own override alone (SW-1711)", async () => {
  await withStandards("icm", async ({ given, init, override, check }) => {
    await init({ config_file: given });
    const { standards_override: _, ...rest } = YAML.parse(fs.readFileSync(given, "utf8"));
    fs.writeFileSync(given, YAML.stringify(rest));
    await init({ config_file: given });
    assert.deepEqual(override(), OVERRIDE);
    assert.deepEqual(check(), []);
  });
});
