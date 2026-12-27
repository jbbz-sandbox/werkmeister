// SW-1525: --config's projects join the fixture's own, take what projects.ts takes, and never name a real Jira.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import YAML from "yaml";

import { fixturePreset, seedFixture } from "../dist/fixture_workspace.js";
import { loadProjects } from "../dist/projects.js";

const jira = { id: "jira", site: "fake", email: "me@example.invalid", project: "AB" };
const github = { id: "github", org: "acme" };
const preset = (projects) => fixturePreset({ config: { projects } });

/** The projects a werkmeister run in the fixture loads. */
function loaded(projects, opts = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-projects-")));
  try {
    seedFixture(root, { ...preset(projects), ...opts });
    const file = path.join(root, "home/.werkmeister/config.yaml");
    return loadProjects(YAML.parse(fs.readFileSync(file, "utf8")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("they join the seeded ones, every key projects.ts reads kept", () => {
  const all = loaded({
    main: { tracker: github, default: true, group_cap: 5, board: { id: 1, ready: "Todo" } },
    mapped: { tracker: jira, repos: ["app"], issue_statuses: { in_review: "Checking" } },
  });
  assert.deepEqual(
    all.map((p) => p.name),
    ["fixture", "main", "mapped"],
  );
  const [, main, mapped] = all;
  assert.deepEqual(
    [main.default, main.groupCap, main.board],
    [true, 5, { id: "1", ready: "Todo" }],
  );
  assert.deepEqual([mapped.repos, mapped.issueStatuses], [["app"], { in_review: "Checking" }]);
  assert.deepEqual(
    loaded(undefined).map((p) => p.name),
    ["fixture"],
  );
});

test("a Jira project points at the fake Jira, or at an address that never resolves", () => {
  const site = (opts) =>
    loaded({ j: { tracker: jira } }, opts).find((p) => p.name === "j").scope.site;
  assert.equal(site(), "https://fixture.invalid");
  assert.equal(site({ jira: "http://127.0.0.1:9" }), "https://127.0.0.1");
});

test("any other Jira site, and what projects.ts refuses, is refused before a run", () => {
  for (const site of [
    "acme.atlassian.net",
    "https://acme.atlassian.net",
    " fake",
    "",
    null,
    ["fake"],
  ])
    assert.throws(
      () => preset({ j: { tracker: { ...jira, site } } }),
      /projects\.j: tracker\.site must be `fake`/,
      JSON.stringify(site),
    );
  const { site, ...noSite } = jira;
  assert.throws(() => preset({ j: { tracker: noSite } }), /projects\.j: tracker\.site must be/);
  assert.throws(() => preset({ j: { tracker: { id: "linear" } } }), /tracker\.id must be one of/);
  assert.throws(() => preset({ "No Name": { tracker: github } }), /name must be lowercase/);
  assert.throws(() => preset(["x"]), /--config projects/);
  assert.throws(
    () => preset({ a: { tracker: github, default: true }, b: { tracker: github, default: true } }),
    /only one project may set default/,
  );
});
