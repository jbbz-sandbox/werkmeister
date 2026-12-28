// SW-1631: each built-in archetype's `standards:` reach a new workspace, as skills in JIT and as
// `_shared/standards.md` rows in ICM, and a repo can leave one out by name.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import * as YAML from "yaml";

import { collectingReporter, withReporter } from "../dist/reporter.js";
import { REGISTRY_DEFAULTS } from "../dist/scaffold.js";
import { checkStandards } from "../dist/standards.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const EXPECTED = {
  "node-web": ["ui", "config", "testing", "typescript"],
  "react-19": ["ui", "config", "testing", "typescript", "react-19"],
  "node-service": ["service", "testing", "security", "typescript", "migrations"],
  "node-tool": ["engineering", "testing", "security", "typescript", "cli"],
  "mcp-client": ["engineering", "testing", "security", "typescript"],
};
const DOMAINS = [...new Set(Object.values(EXPECTED).flat())];

/** Init over one *archetype* service; returns the standards the workspace got and the check's result. */
async function init(strategy, archetype, fragment) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "archetype-standards-"));
  const tree = path.join(tmp, "standards");
  const ws = path.join(tmp, "features", "demo-ws");
  const repo = path.join(ws, "code", "app");
  fs.mkdirSync(tree);
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".werkmeister"), { recursive: true });
  for (const domain of DOMAINS)
    fs.writeFileSync(
      path.join(tree, `${domain}.md`),
      `---\ndomain: ${domain}\nsummary: ${domain}\napplies_to: ["**/*.ts"]\n---\n\n# ${domain}\n`,
    );
  execFileSync("git", ["init", "-q", repo]);
  if (fragment) fs.writeFileSync(path.join(repo, ".werkmeister", "services.yaml"), fragment);
  fs.writeFileSync(
    path.join(ws, ".werkmeister", "workspace.yml"),
    `task: t\nwork_type: feature\nfeature: demo\nrepos: app\nservices: svc\ncontext_strategy: ${strategy}\n`,
  );
  try {
    return await withSandboxHome(
      async () => {
        const reporter = collectingReporter();
        await withReporter(reporter, () => initWorkspace({}, ws, { build: false }));
        const written = [...reporter.text().matchAll(/Wrote (\/.+)/g)].map((m) => m[1]);
        assert.ok(written.length);
        for (const file of written) assert.ok(file.startsWith(tmp + path.sep), file);
        const got =
          strategy === "jit"
            ? fs
                .readdirSync(path.join(ws, ".claude", "skills"))
                .flatMap((n) => /^w9r-(.+)-standard$/.exec(n)?.[1] ?? [])
            : DOMAINS.filter((d) =>
                fs
                  .readFileSync(path.join(ws, "_shared", "standards.md"), "utf8")
                  .includes(`\n| ${d} | `),
              );
        return { got: got.sort(), check: checkStandards() };
      },
      {
        services: YAML.stringify({
          archetypes: REGISTRY_DEFAULTS.archetypes,
          services: { svc: { repo: "app", type: "api", port_offset: 1, archetype } },
          repos: { app: { services: ["svc"] } },
        }),
        config:
          `paths:\n  repos_root: ${path.join(tmp, "repos")}\n  workspaces_root: ${path.dirname(ws)}\n` +
          `overrides:\n  standards_dir: ${tree}\n`,
      },
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test("the built-in archetypes list these standards", () => {
  const lists = Object.entries(REGISTRY_DEFAULTS.archetypes).map(([k, v]) => [k, v.standards]);
  assert.deepEqual(Object.fromEntries(lists), EXPECTED);
});

for (const strategy of ["jit", "icm"]) {
  for (const [archetype, standards] of Object.entries(EXPECTED)) {
    test(`${strategy}: a ${archetype} workspace gets exactly its archetype's standards`, async () => {
      const { got, check } = await init(strategy, archetype);
      assert.deepEqual(got, [...standards].sort());
      assert.deepEqual(check.errors, []);
      assert.deepEqual(check.warnings, []);
    });
  }

  test(`${strategy}: a repo leaves out one of its archetype's standards by name`, async () => {
    const { got } = await init(
      strategy,
      "node-tool",
      "services:\n  svc:\n    path: .\n    archetype: node-tool\nrepo:\n  standards_remove: [security]\n",
    );
    assert.deepEqual(got, ["cli", "engineering", "testing", "typescript"]);
  });
}
