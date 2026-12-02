// SW-1315: compose starts a service's deps' deps too (withLocalDeps), so the /etc/hosts check of
// `feature up --service` covers the whole depends_on chain, not only the direct deps.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { serviceHosts } from "../dist/lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const service = (name, dep) => `  ${name}:
    type: cli
    repo: app
    path: packages/${name}
    test: "true"
${dep ? `    depends_on: [${dep}]\n` : ""}    feature_router:
      hostname: ${name}.test
`;

const SERVICES = `services:
${service("lib", "dep")}${service("dep", "dep2")}${service("dep2")}${service("other")}repos:
  app:
    services: [lib, dep, dep2, other]
    path_mappings:
      packages/lib: lib
      packages/dep: dep
      packages/dep2: dep2
      packages/other: other
`;

const init = (fx) =>
  withReporter(collectingReporter(), () => initWorkspace({}, fx.workspace, { build: false }));

test("a service's hosts cover its deps' deps, the whole chain compose starts (SW-1315)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      await init(fx);
      assert.deepEqual(serviceHosts(fx.workspace, "lib"), ["dep.test", "dep2.test", "lib.test"]);
      assert.deepEqual(serviceHosts(fx.workspace, "dep"), ["dep.test", "dep2.test"]);
    },
    { services: SERVICES, workspaceServices: ["lib"] },
  );
});

test("a depends_on cycle ends: each service is visited once (SW-1315)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      await init(fx);
      // A hand-edited compose.yml can close the loop; the walk must still end.
      const compose = path.join(fx.workspace, "compose.yml");
      fs.writeFileSync(
        compose,
        "services:\n  lib: { depends_on: [dep] }\n  dep: { depends_on: [dep2] }\n  dep2: { depends_on: [lib] }\n",
      );
      assert.deepEqual(serviceHosts(fx.workspace, "lib"), ["dep.test", "dep2.test", "lib.test"]);
    },
    { services: SERVICES, workspaceServices: ["lib"] },
  );
});
