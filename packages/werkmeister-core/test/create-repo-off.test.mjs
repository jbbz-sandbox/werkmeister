// SW-1579: `workspace new` for a repo turned off on this machine stops before it creates
// anything, and says how to turn the repo on, instead of `Unknown service(s)`.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { servicesLocalYamlPath } from "../dist/config.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { provisionWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const create = (inputs) =>
  withReporter(collectingReporter(), () => provisionWorkspace(inputs, { build: false }));

test("a repo that is off, or a service of one, refuses the create and leaves no folder", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      fs.writeFileSync(servicesLocalYamlPath(), "disabled_fragments: [app]\n");
      for (const inputs of [
        { feature: "off-repo", repos: "app" },
        { feature: "off-service", services: "api" },
      ]) {
        await assert.rejects(create(inputs), (e) => {
          assert.match(e.message, /^app is off on this machine, so no workspace was created\./);
          assert.match(e.message, /tick it in `werkmeister machine setup`/);
          assert.ok(e.message.includes(servicesLocalYamlPath()), e.message);
          return true;
        });
        assert.equal(fs.existsSync(path.join(fx.root, "ws", inputs.feature)), false);
      }

      fs.writeFileSync(servicesLocalYamlPath(), "disabled_fragments: []\n");
      await create({ feature: "on-repo", repos: "app" });
      assert.equal(fs.existsSync(path.join(fx.root, "ws", "on-repo")), true);
    },
    { fragment: "services:\n  api:\n    path: apps/api\n" },
  );
});
