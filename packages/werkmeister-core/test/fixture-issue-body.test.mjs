// SW-884: the fake gh's `issue view` gives the text a test chose, and a create reads and prints as a person's would.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { fixturePreset, printedWorkspace, seedFixture } from "../dist/fixture_workspace.js";

const issue = "o/app#1";

/** What the fake gh's `issue view` answers in a fixture seeded with *opts*. */
function viewed(opts) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-issue-")));
  try {
    seedFixture(root, fixturePreset(opts));
    return JSON.parse(
      execFileSync(path.join(root, "bin", "gh"), ["issue", "view", "1", "-R", "o/app"], {
        encoding: "utf8",
      }),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("issue view gives the body, title and comments, and the fixture's own without them", () => {
  const given = viewed({
    issue,
    issueBody: 'Fix `lib`\n"quoted"\n',
    issueTitle: "Wrong total",
    issueComments: "- First\n- 'Second: two'\n",
  });
  assert.equal(given.body, 'Fix `lib`\n"quoted"\n');
  assert.equal(given.title, "Wrong total");
  assert.deepEqual(
    given.comments.map((c) => c.body),
    ["First", "Second: two"],
  );
  assert.equal(given.state, "OPEN");
  const plain = viewed({ issue });
  assert.deepEqual([plain.title, plain.body, plain.comments], ["fixture issue", undefined, []]);
});

test("they need a GitHub issue, and comments a YAML list of texts", () => {
  assert.throws(() => fixturePreset({ issueBody: "x" }), /need --issue with a GitHub ref/);
  assert.throws(
    () => fixturePreset({ issue: "SW-1", issueTitle: "x" }),
    /need --issue with a GitHub ref/,
  );
  for (const issueComments of ["one text", "- 1", "- { body: x }", ""])
    assert.throws(() => fixturePreset({ issue, issueComments }), /a YAML list of texts/);
});

test("with a body, demo names no services, which a create would take over the issue's", () => {
  assert.deepEqual(fixturePreset({ issue, issueBody: "x" }).workspaceServices, []);
  assert.deepEqual(fixturePreset({ issue, issueComments: "[x]" }).workspaceServices, []);
  // --gate needs demo-lib, and a title alone is only shown.
  assert.equal(fixturePreset({ issue, issueBody: "x", gate: true }).workspaceServices, undefined);
  assert.equal(fixturePreset({ issue, issueTitle: "x" }).workspaceServices, undefined);
});

test("--print reads the workspace a create made", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fixture-create-"));
  try {
    const demo = path.join(dir, "demo");
    fs.mkdirSync(demo);
    // --slots-full and --queue leave folders there too, with no workspace.yml.
    fs.mkdirSync(path.join(dir, "a-queued"));
    assert.equal(printedWorkspace(demo), demo);
    fs.mkdirSync(path.join(dir, "f/.werkmeister"), { recursive: true });
    fs.writeFileSync(path.join(dir, "f/.werkmeister/workspace.yml"), "feature: f\n");
    assert.equal(printedWorkspace(demo), path.join(dir, "f"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
