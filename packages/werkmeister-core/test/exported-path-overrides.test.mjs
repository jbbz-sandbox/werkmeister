// SW-1677: a path override exported by the shell (env.sh writes them) beat withSandboxHome's temp home,
// so a direct `node --test` could write the person's real registry.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import { servicesYamlPath } from "../dist/config.js";
import { syncRegistry } from "../dist/registry_sync.js";
import { withSandboxHome } from "./fixtures.mjs";
import { resolverVars } from "./resolver-vars.mjs";

/** Path variables withSandboxHome leaves to the caller, each with why. */
const EXEMPT = {
  WERKMEISTER_CONFIG_FILE: "withSandboxHome points it at the temp home",
  WERKMEISTER_ROOT: "a code checkout; pinWerkmeisterRoot() sets it",
  WERKMEISTER_TEMP_HOME: "with-temp-home's own marker, not a path core writes",
  WERKMEISTER_CLAUDE_TOKEN_FILE: "with-temp-home's own temp folder",
  WERKMEISTER_WORKSPACES_ROOT:
    "tests set it before the call; fixtures.mjs drops the shell's on load",
};
// resolverVars() can't see these two (read by shell, compose and a computed name).
const OVERRIDES = [
  ...resolverVars().filter(
    (v) => v.startsWith("WERKMEISTER_") && !v.endsWith("_BIN") && !(v in EXEMPT),
  ),
  "WERKMEISTER_CERTS_DIR",
  "WERKMEISTER_REPOS_ROOT",
];

/** Run *fn* with each of *vars* exported as a path under a scratch folder, then restore them. */
async function withExported(vars, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exported-"));
  const prev = Object.fromEntries(vars.map((v) => [v, process.env[v]]));
  for (const v of vars) process.env[v] = path.join(dir, v);
  try {
    await fn(dir);
  } finally {
    for (const [k, v] of Object.entries(prev))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("the registry is written under the temp home, not to an exported WERKMEISTER_SERVICES_YAML", () =>
  withExported(["WERKMEISTER_SERVICES_YAML"], async (dir) => {
    const exported = process.env.WERKMEISTER_SERVICES_YAML;
    const fragment = path.join(dir, "repos", "app", ".werkmeister", "services.yaml");
    fs.mkdirSync(path.dirname(fragment), { recursive: true });
    fs.writeFileSync(fragment, "services:\n  api: {}\n");
    await withSandboxHome(
      (home) => {
        fs.rmSync(path.join(home, "services.yaml"));
        const [step] = syncRegistry();
        assert.equal(step.ok, true, step.detail);
        assert.equal(servicesYamlPath(), path.join(home, "services.yaml"));
        assert.ok(fs.existsSync(path.join(home, "services.yaml")));
      },
      { config: `paths:\n  repos_root: ${path.join(dir, "repos")}\n` },
    );
    assert.equal(fs.existsSync(exported), false);
    assert.equal(process.env.WERKMEISTER_SERVICES_YAML, exported);
  }));

test("every exported path override is unset inside and has its value back afterwards, also on a throw", () =>
  withExported(OVERRIDES, async (dir) => {
    assert.ok(OVERRIDES.includes("WERKMEISTER_CACHE_FILE"), "the scan saw nothing");
    const set = () => OVERRIDES.filter((v) => process.env[v] !== undefined);
    await withSandboxHome(() => assert.deepEqual(set(), []));
    await assert.rejects(
      withSandboxHome(() => {
        throw new Error("boom");
      }),
      /boom/,
    );
    for (const v of OVERRIDES) assert.equal(process.env[v], path.join(dir, v));
  }));

test("a WERKMEISTER_WORKSPACES_ROOT the shell exports does not reach a test; one the test sets does", async () => {
  const url = (rel) => JSON.stringify(new URL(rel, import.meta.url).href);
  const code = `
    const { withSandboxHome } = await import(${url("./fixtures.mjs")});
    const { workspacesRoot } = await import(${url("../dist/config.js")});
    const roots = [];
    await withSandboxHome((home) => roots.push(workspacesRoot().startsWith(home)));
    process.env.WERKMEISTER_WORKSPACES_ROOT = "/set/by/test";
    await withSandboxHome(() => roots.push(workspacesRoot()));
    console.log(JSON.stringify(roots));`;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--input-type=module", "-e", code],
    { env: { ...process.env, WERKMEISTER_WORKSPACES_ROOT: "/exported/by/shell" } },
  );
  assert.deepEqual(JSON.parse(stdout), [true, "/set/by/test"]);
});
