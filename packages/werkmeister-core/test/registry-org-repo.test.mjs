// SW-1598: `registry sync` reads fragments only under repos_root, so an organization repo
// (`overrides.standards_dir`) cloned elsewhere lost its archetypes without a word.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

import { servicesYamlPath } from "../dist/config.js";
import { syncRegistry } from "../dist/registry_sync.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { withSandboxHome } from "./fixtures.mjs";

const NOT_READ = /was not read, so nothing it defines is in the registry/;
const ORG = "archetypes:\n  org-web:\n    test: npm test\n";
const APP = "services:\n  api: {}\n";

function writeFragment(checkout, text) {
  fs.mkdirSync(path.join(checkout, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(checkout, ".werkmeister", "services.yaml"), text);
}

/** Run *fn* under a temp HOME whose config names *org* (relative to `root`) as `standards_dir`. */
const withOrg = (org, fn) =>
  withSandboxHome(async () => {
    const root = path.join(os.homedir(), "work");
    const repos = path.join(root, "repos");
    const dir = path.join(root, org);
    fs.mkdirSync(repos, { recursive: true });
    fs.mkdirSync(dir, { recursive: true });
    const config = process.env.WERKMEISTER_CONFIG_FILE;
    // services_yaml is pinned: an exported WERKMEISTER_SERVICES_YAML would send the write to a real registry.
    fs.writeFileSync(
      config,
      `paths:\n  repos_root: ${repos}\n  workspaces_root: ${root}/features\n` +
        `overrides:\n  standards_dir: ${dir}\n  services_yaml: ${path.dirname(config)}/services.yaml\n`,
    );
    await fn({ root, repos, dir });
  });

async function sync(opts = {}) {
  const reporter = collectingReporter();
  const [step] = await withReporter(reporter, async () => syncRegistry(opts));
  return { step, log: reporter.text() };
}

const archetypesIn = (file) => Object.keys(parse(fs.readFileSync(file, "utf8")).archetypes);

test("an organization fragment outside repos_root is warned about, and the registry is still written", () =>
  withOrg("elsewhere/org", async ({ repos, dir }) => {
    writeFragment(path.join(repos, "app"), APP);
    writeFragment(dir, ORG);
    const { step, log } = await sync();
    assert.match(log, NOT_READ);
    assert.ok(log.includes(path.join(dir, ".werkmeister", "services.yaml")), log);
    assert.ok(log.includes(`directly under ${repos}.`), log);

    assert.equal(step.ok, true, step.detail);
    const tempHome = path.dirname(process.env.WERKMEISTER_CONFIG_FILE);
    assert.equal(servicesYamlPath(), path.join(tempHome, "services.yaml"));
    assert.ok(step.detail.includes(`generated ${servicesYamlPath()}`), step.detail);
    assert.ok(!archetypesIn(servicesYamlPath()).includes("org-web"));
  }));

test("the warning also comes when the sync fails because no repo has a fragment", () =>
  withOrg("elsewhere/org", async ({ dir }) => {
    writeFragment(dir, ORG);
    const { step, log } = await sync();
    assert.equal(step.ok, false);
    assert.match(log, NOT_READ);
  }));

test("no warning when the checkout is directly under repos_root", () =>
  withOrg("repos/org", async ({ dir }) => {
    writeFragment(dir, ORG);
    const { log } = await sync();
    assert.doesNotMatch(log, NOT_READ);
    assert.ok(archetypesIn(servicesYamlPath()).includes("org-web"), "it was read");
  }));

test("no warning when repos_root holds a symlink to the checkout", () =>
  withOrg("elsewhere/org", async ({ repos, dir }) => {
    writeFragment(dir, ORG);
    fs.symlinkSync(dir, path.join(repos, "linked"));
    const { log } = await sync();
    assert.doesNotMatch(log, NOT_READ);
    assert.ok(archetypesIn(servicesYamlPath()).includes("org-web"), "it was read");
  }));

test("no warning when --from names the checkout", () =>
  withOrg("elsewhere/org", async ({ root, repos, dir }) => {
    writeFragment(path.join(repos, "app"), APP);
    writeFragment(dir, ORG);
    const target = path.join(root, "proof.yaml");
    const { log } = await sync({ from: dir, target });
    assert.doesNotMatch(log, NOT_READ);
    assert.ok(archetypesIn(target).includes("org-web"), "it was read");
  }));

test("no warning for a standards checkout that has no fragment", () =>
  withOrg("elsewhere/org", async ({ repos }) => {
    writeFragment(path.join(repos, "app"), APP);
    const { step, log } = await sync();
    assert.equal(step.ok, true, step.detail);
    assert.doesNotMatch(log, NOT_READ);
  }));
