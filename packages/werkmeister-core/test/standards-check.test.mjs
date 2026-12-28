// The gate's whole value is failing when there is nothing to check. A missing or
// empty tree reporting "0 modules checked" and exiting 0 is the bug this guards.
//
// `moduleCount === 0` is also the CLI's render discriminator: those two paths
// print the bare message, every other failure prints the "N problem(s)" header
// and an indented list. Pinned here so a change to either shape is caught in
// core rather than as a silent formatting drift in `sandbox standards check`.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import {
  buildStandardsManifest,
  checkStandards,
  serviceStandardsProblems,
  validateServiceStandards,
} from "../dist/standards.js";
import { pinWerkmeisterRoot } from "./fixtures.mjs";

pinWerkmeisterRoot();

/**
 * Run `fn` with the standards tree pointed at `standardsDir`.
 *
 * The temp home gets its own services.yaml as well: `validateServiceStandards`
 * reads the registry, so borrowing the developer's would make the assertions
 * depend on whatever archetypes that machine happens to declare.
 */
function withStandardsDir(standardsDir, fn, services = "services:\n  demo:\n    type: api\n") {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-standards-"));
  const cfg = path.join(home, "config.yaml");
  // services_yaml pinned too: the override beats a WERKMEISTER_SERVICES_YAML exported by env.sh.
  fs.writeFileSync(
    cfg,
    `version: 1\noverrides:\n  standards_dir: ${standardsDir}\n  services_yaml: ${path.join(home, "services.yaml")}\n`,
  );
  fs.writeFileSync(path.join(home, "services.yaml"), services);
  const prev = process.env.WERKMEISTER_CONFIG_FILE;
  process.env.WERKMEISTER_CONFIG_FILE = cfg;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.WERKMEISTER_CONFIG_FILE;
    else process.env.WERKMEISTER_CONFIG_FILE = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test("checkStandards returns errors as data and never exits", () => {
  const result = checkStandards();
  assert.equal(typeof result.dir, "string");
  assert.equal(typeof result.moduleCount, "number");
  assert.ok(Array.isArray(result.errors));
});

test("a well-formed tree reports no errors and a non-zero module count", () => {
  // Against a fixture tree, not the developer's: this used to assert that
  // whoever ran it happened to have a configured machine, which is why it
  // failed on CI and passed everywhere else.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-tree-"));
  fs.writeFileSync(
    path.join(dir, "demo.md"),
    "---\ndomain: demo\nsummary: a well-formed module\napplies_to:\n  - '**/*.ts'\n---\n\n# Demo\n",
  );
  const result = withStandardsDir(dir, () => checkStandards());
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.ok(result.moduleCount > 0, "an empty tree must not read as success");
});

// SW-1446: a new registry default must not fail checkouts whose tree lacks its module yet.
const NEWBIE = { newbie: { standards: ["missing"] } };

test("a used archetype naming a missing module is an error", () => {
  const used = { web: { archetype: "newbie" } };
  const { errors, warnings } = serviceStandardsProblems(used, { demo: {} }, NEWBIE);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /archetype 'newbie' lists unknown standard 'missing'/);
  assert.deepEqual(warnings, []);
  assert.deepEqual(validateServiceStandards(used, { demo: {} }, NEWBIE), errors);
});

test("an unused archetype naming a missing module is a warning, not an error", () => {
  const unused = { api: { type: "api" } };
  const { errors, warnings } = serviceStandardsProblems(unused, { demo: {} }, NEWBIE);
  assert.deepEqual(errors, []);
  assert.deepEqual(validateServiceStandards(unused, { demo: {} }, NEWBIE), []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /archetype 'newbie' lists unknown standard 'missing'/);
});

test("a used built-in archetype warns about a missing default and fails on any other name (SW-1631)", () => {
  const used = { tool: { archetype: "node-tool" } };
  const local = { "node-tool": { standards: ["testing", "security", "typo"] } };
  const { errors, warnings } = serviceStandardsProblems(used, { testing: {} }, local);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /archetype 'node-tool' lists unknown standard 'typo'/);
  assert.equal(warnings.length, 1);
  assert.match(
    warnings[0],
    /archetype 'node-tool' lists unknown standard 'security'.*update your standards checkout/,
  );
  // JIT workspace init prints this list, so the missing default stays visible there.
  assert.deepEqual(validateServiceStandards(used, { testing: {} }, local), [
    ...errors,
    ...warnings,
  ]);
});

test("checkStandards returns an unused archetype's missing module in warnings", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-tree-"));
  try {
    fs.writeFileSync(
      path.join(dir, "demo.md"),
      "---\ndomain: demo\nsummary: a well-formed module\napplies_to:\n  - '**/*.ts'\n---\n\n# Demo\n",
    );
    const result = withStandardsDir(
      dir,
      checkStandards,
      "archetypes:\n  newbie:\n    standards: [missing]\nservices:\n  demo:\n    type: api\n",
    );
    assert.deepEqual(result.errors, []);
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /archetype 'newbie'/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("checkStandards reports a repo that names a standard the tree lacks (SW-937)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-tree-"));
  try {
    fs.writeFileSync(
      path.join(dir, "demo.md"),
      "---\ndomain: demo\nsummary: a well-formed module\napplies_to:\n  - '**/*.ts'\n---\n\n# Demo\n",
    );
    const check = (repo) =>
      withStandardsDir(
        dir,
        checkStandards,
        `services:\n  demo:\n    type: api\nrepos:\n  app:\n    services: [demo]\n    ${repo}\n`,
      ).errors;
    assert.deepEqual(check("standards: [demo]"), []);
    const errors = check("standards_remove: [dem]");
    assert.equal(errors.length, 1);
    assert.match(errors[0], /repo 'app' lists unknown standard 'dem' under `standards_remove:`/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing tree is one error, not a silent success", () => {
  const dir = path.join(os.tmpdir(), "sandbox-standards-does-not-exist");
  const result = withStandardsDir(dir, checkStandards);
  assert.equal(result.dir, dir);
  assert.equal(result.moduleCount, 0);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /^standards tree not found: /);
});

test("an existing but empty tree is one error, not '0 modules checked'", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-empty-tree-"));
  try {
    const result = withStandardsDir(dir, checkStandards);
    assert.equal(result.moduleCount, 0);
    assert.deepEqual(result.errors, [`no standard modules found in ${dir}`]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a malformed module is reported alongside a non-zero module count", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-bad-tree-"));
  try {
    fs.writeFileSync(path.join(dir, "bogus.md"), "---\ndomain: bogus\n---\n\nBody.\n");
    const result = withStandardsDir(dir, checkStandards);
    // Non-zero count is what tells the CLI to use the "N problem(s)" header.
    assert.equal(result.moduleCount, 1);
    assert.ok(
      result.errors.some((e) => e.startsWith("bogus.md: missing or empty `summary:`")),
      `expected the frontmatter errors, got: ${result.errors.join("; ")}`,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the manifest compiles the phase gate, and omits it when there is none", () => {
  const modules = { ui: { summary: "ui", applies_to: ["**/*.tsx"] } };
  const gated = buildStandardsManifest(["ui"], modules, { note: "decision", status: "decided" });
  assert.deepEqual(gated.phase_gate, { note: "decision", status: "decided" });
  assert.ok(!("phase_gate" in buildStandardsManifest(["ui"], modules, null)));
  assert.ok(!("phase_gate" in buildStandardsManifest(["ui"], modules)));
});
