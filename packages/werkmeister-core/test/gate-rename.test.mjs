// SW-498: a renamed service maps to its compose id through its own `path:`, not a `repo:` block path listed first.

import assert from "node:assert/strict";
import { test } from "node:test";

import { clean, deps, failed, gate, icmWorkspace, REGISTRY, stubRun } from "./gate-helpers.mjs";

test("gate maps a renamed service through its own path when a repo: block path comes first (SW-498)", async () => {
  // registry_sync merges a fragment's repo: path_mappings (SW-450) ahead of each service's own path.
  const branch = {
    services: {
      api: REGISTRY.services.api,
      "lib-renamed": { type: "library", path: "packages/lib", test: "npm test -w lib" },
    },
    repos: {
      app: {
        ...REGISTRY.repos.app,
        services: ["api", "lib-renamed"],
        path_mappings: {
          "docs/lib": "lib-renamed",
          "apps/api": "api",
          "packages/lib": "lib-renamed",
        },
      },
    },
  };
  const ws = icmWorkspace();
  try {
    const d = deps([], { branchRegistry: () => branch });
    const r = stubRun([
      [/^docker ps/, { stdout: "feat-lib\n" }],
      [/diff --name-only/, { stdout: "packages/lib/y.ts\n" }],
    ]);
    Object.assign(d, { run: r.run, calls: r.calls });
    const g = await gate(ws, d);
    assert.deepEqual(failed(g), []);
    assert.ok(d.calls.includes("docker exec feat-lib sh -c npm test -w lib"), d.calls.join("\n"));
    assert.match(
      g.checks.find((c) => c.name === "registry").detail,
      /names lib-renamed as lib .*werkmeister registry/,
    );
  } finally {
    clean(ws);
  }
});

test("a new service sharing its path through a list mapping is not renamed onto its neighbour (SW-498, SW-1087)", async () => {
  const branch = {
    services: {
      ...REGISTRY.services,
      worker: { type: "api", path: "apps/api", test: "npm test -w worker" },
    },
    repos: {
      app: {
        ...REGISTRY.repos.app,
        services: ["api", "lib", "worker"],
        path_mappings: { "apps/api": ["api", "worker"], "packages/lib": "lib" },
      },
    },
  };
  const ws = icmWorkspace();
  try {
    const d = deps([], { branchRegistry: () => branch });
    const r = stubRun([
      [/^docker ps/, { stdout: "feat-api\nfeat-lib\n" }],
      [/diff --name-only/, { stdout: "apps/api/x.ts\n" }],
    ]);
    Object.assign(d, { run: r.run, calls: r.calls });
    const g = await gate(ws, d);
    assert.doesNotMatch(g.checks.find((c) => c.name === "registry")?.detail ?? "", /worker as api/);
  } finally {
    clean(ws);
  }
});
