// SW-1302: `feature up --service` warned about every routed host in the registry. A
// one-service start checks the hosts of that service and what compose starts with it.

import assert from "node:assert/strict";
import { test } from "node:test";

import { serviceHosts } from "../dist/lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const SERVICES = `services:
  lib:
    type: cli
    repo: app
    path: packages/lib
    test: "true"
    depends_on: [dep]
    feature_router:
      hostname: lib.test
  dep:
    type: cli
    repo: app
    path: packages/dep
    test: "true"
    feature_router:
      hostname: dep.test
  other:
    type: cli
    repo: app
    path: packages/other
    test: "true"
    feature_router:
      hostname: other.test
repos:
  app:
    services: [lib, dep, other]
    path_mappings:
      packages/lib: lib
      packages/dep: dep
      packages/other: other
`;

test("a service's hosts are its own and its deps', not the rest of the registry's", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      assert.deepEqual(serviceHosts(fx.workspace, "lib"), ["dep.test", "lib.test"]);
      assert.deepEqual(serviceHosts(fx.workspace, "dep"), ["dep.test"]);
    },
    { services: SERVICES, workspaceServices: ["lib"] },
  );
});
