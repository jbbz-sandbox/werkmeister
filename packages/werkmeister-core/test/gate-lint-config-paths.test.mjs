// SW-1489: a change to only this repo's lint config runs the gate's lint row, not every service's tests.
// `.gitattributes` still runs core's: two of its tests read the file.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

import { mapTouched, unmappedFiles } from "../dist/pr_lifecycle.js";
import { clean, deps, gate, icmWorkspace, REGISTRY } from "./gate-helpers.mjs";

const { repo } = parse(
  fs.readFileSync(new URL("../../../.werkmeister/services.yaml", import.meta.url), "utf8"),
);
const CORE = "werkmeister-core";
// Two services, so a file that reaches every service shows as more than core.
const APP = { ...repo, services: [CORE, "docs-site"], lint: "pnpm lint", format: undefined };

/** The gate's lint and test rows on a branch that changed only *file*, under this repo's own mappings. */
async function rowsFor(file) {
  const ws = icmWorkspace();
  try {
    const d = deps([[/diff --name-only origin\/main\.\.\.HEAD/, { stdout: `${file}\n` }]], {
      services: {
        [CORE]: { ...REGISTRY.services.lib, test: "npm test" },
        "docs-site": { ...REGISTRY.services.lib, port_offset: 4, test: "npm test" },
      },
      repos: { app: APP },
    });
    // `deps` lists its own `docker ps` answer first; this repo's containers have other names.
    const run = d.run;
    d.run = async (bin, args, ...rest) =>
      bin === "docker" && args[0] === "ps"
        ? { stdout: `feat-${CORE}\nfeat-docs-site\n`, stderr: "", code: 0 }
        : run(bin, args, ...rest);
    const g = await gate(ws, d);
    assert.equal(g.ok, true, JSON.stringify(g.checks.filter((c) => !c.ok)));
    return g.checks.map((c) => c.name).filter((n) => n === "lint" || n.startsWith("test "));
  } finally {
    clean(ws);
  }
}

test("this repo maps biome.jsonc to no service and .gitattributes to core alone (SW-1489)", () => {
  assert.deepEqual(unmappedFiles(["biome.jsonc", ".gitattributes"], APP), []);
  assert.deepEqual(mapTouched(["biome.jsonc"], APP), []);
  assert.deepEqual(mapTouched([".gitattributes"], APP), [CORE]);
});

test("a biome.jsonc change runs the lint row and no test row (SW-1489)", async () => {
  assert.deepEqual(await rowsFor("biome.jsonc"), ["lint"]);
});

test("a .gitattributes change runs the lint row and core's test row only (SW-1489)", async () => {
  assert.deepEqual(await rowsFor(".gitattributes"), ["lint", `test ${CORE}`]);
});
