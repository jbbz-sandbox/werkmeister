// addProject / removeProject / setDefaultProject write ~/.werkmeister/config.yaml; tokens go to secrets.env only.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { withSandboxHome } from "./fixtures.mjs";

const { addProject, removeProject, setDefaultProject, workspacesUsingProject, siteHasToken } =
  await import("../dist/projects_write.js");
const { loadProjects } = await import("../dist/projects.js");
const { ProjectError } = await import("../dist/issue_tracker.js");
const { secretValue } = await import("../dist/global_config.js");
const { workspacesRoot } = await import("../dist/config.js");

const SITE = "https://acme.atlassian.net";
const jira = (key) => ({ tracker: { id: "jira", site: SITE, email: "a@b.c", project: key } });
const gh = { tracker: { id: "github", org: "acme" } };

test("the first project becomes the default; a duplicate refuses; tokens stay out of config.yaml", () =>
  withSandboxHome((home) => {
    const p = addProject("one", jira("SW"), { token: "tok1" });
    assert.equal(p.default, true);
    assert.throws(() => addProject("one", gh), /already/);
    assert.equal(addProject("two", gh).default, false);
    assert.equal(secretValue("JIRA_API_TOKEN_ACME_ATLASSIAN_NET"), "tok1");
    assert.doesNotMatch(fs.readFileSync(path.join(home, "config.yaml"), "utf8"), /tok1/);
  }));

test("a second project on a site with a token leaves the token alone; a placeholder does not count", () =>
  withSandboxHome(() => {
    assert.equal(siteHasToken(SITE), false);
    addProject("one", jira("SW"), { token: "tok1" });
    assert.equal(siteHasToken(SITE), true);
    addProject("two", jira("AB"), { token: "other" });
    assert.equal(secretValue("JIRA_API_TOKEN_ACME_ATLASSIAN_NET"), "tok1");
  }));

test("an invalid project is refused and nothing is written", () =>
  withSandboxHome(() => {
    assert.throws(() => addProject("bad", { tracker: { id: "jira" } }), ProjectError);
    assert.deepEqual(loadProjects(), []);
  }));

test("remove refuses while a workspace uses the project, never drops the token", () =>
  withSandboxHome(() => {
    addProject("acme", jira("SW"), { token: "tok1" });
    addProject("other", gh);
    const ws = path.join(workspacesRoot(), "feat");
    fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
    fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "project: acme\n");
    assert.deepEqual(workspacesUsingProject("acme"), ["feat"]);
    assert.throws(() => removeProject("acme"), /feat/);
    fs.rmSync(ws, { recursive: true });
    removeProject("acme");
    assert.deepEqual(
      loadProjects().map((p) => p.name),
      ["other"],
    );
    assert.equal(secretValue("JIRA_API_TOKEN_ACME_ATLASSIAN_NET"), "tok1");
  }));

test("setDefaultProject leaves exactly one default", () =>
  withSandboxHome(() => {
    addProject("one", gh);
    addProject("two", gh);
    setDefaultProject("two");
    assert.deepEqual(
      loadProjects()
        .filter((p) => p.default)
        .map((p) => p.name),
      ["two"],
    );
    assert.throws(() => setDefaultProject("nope"), ProjectError);
  }));
