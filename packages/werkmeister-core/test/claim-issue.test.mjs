// SW-1320: `workspace new` moves its issue and each group member to In Progress, so a second machine's
// ready list leaves them out; `issue start` then moves nothing but still starts cycle time.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { resolveIssueStatuses, startIssue } from "../dist/issue_status.js";
import { metricsPath } from "../dist/metrics.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { provisionWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

// The fixture's project resolves `o/<repo>#N` to its fake gh; `issue` seeds the issue it answers.
const FIXTURE = { slotsFull: true, issue: "o/app#1" };
// No gh call yet: no log file.
const ghLines = (fx) =>
  (fs.existsSync(fx.ghLog) ? fs.readFileSync(fx.ghLog, "utf8") : "").split("\n");
const labelled = (fx) =>
  ghLines(fx)
    .filter((l) => / --add-label status: in progress$/.test(l))
    .map((l) => l.split(" ")[2]);

test("create moves the issue and each group member to In Progress, naming workspace and machine", async () => {
  await withFixtureWorkspace(async (fx) => {
    const reporter = collectingReporter();
    const dir = await withReporter(reporter, () =>
      provisionWorkspace(
        { feature: "claim", repos: "app", issue_id: "o/app#1", group: "o/app#2" },
        { build: false },
      ),
    );
    assert.deepEqual(labelled(fx), ["1", "2"], ghLines(fx).join("\n"));
    const comment = `created on ${os.hostname()}.`;
    for (const n of ["1", "2"])
      assert.ok(
        ghLines(fx).some(
          (l) =>
            l.startsWith(`issue comment ${n} -R o/app --body Workspace ${path.basename(dir)} `) &&
            l.endsWith(comment),
        ),
        ghLines(fx).join("\n"),
      );
    assert.match(
      reporter.text(),
      /Issue: o\/app#1 → status: in progress; o\/app#2 → status: in progress/,
    );
  }, FIXTURE);
});

test("a create whose init fails never moves the issue", async () => {
  await withFixtureWorkspace(async (fx) => {
    const reporter = collectingReporter();
    await assert.rejects(
      withReporter(reporter, () =>
        provisionWorkspace(
          { feature: "broken", repos: "app,../outside", issue_id: "o/app#1" },
          { build: false },
        ),
      ),
    );
    // Failed in init, past the issue check: the workspace root was made.
    assert.match(reporter.text(), /must be a folder directly under/, reporter.text());
    assert.deepEqual(labelled(fx), []);
  }, FIXTURE);
});

test("issue start on an issue create already moved: no move, but cycle time starts there (D1)", async () => {
  await withSandboxHome(async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "claimed-"));
    fs.mkdirSync(path.join(ws, ".werkmeister"));
    fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "issue_id: SW-9\n");
    const updates = [];
    const tracker = {
      id: "jira",
      fetchIssue: async (ref) => ({ ref, status: "In Progress", statusCategory: "indeterminate" }),
      updateIssue: async (ref, u) => updates.push([ref, u]),
    };
    const line = await startIssue(ws, tracker, resolveIssueStatuses({}, "jira"));
    assert.equal(line, "SW-9 already In Progress");
    assert.deepEqual(updates, []);
    const starts = fs
      .readFileSync(metricsPath(new Date().toISOString()), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((e) => e.event === "issue.start");
    assert.deepEqual(
      starts.map((e) => [e.workspace, e.ticket]),
      [[path.basename(ws), "SW-9"]],
    );
    fs.rmSync(ws, { recursive: true, force: true });
  });
});

// SW-1328: the fixture's only project held `o/<repo>#N` refs, so a Jira key was refused before it reached the fake Jira.
test("create with a Jira key moves it to In Progress through the fixture's fake Jira", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      await provisionWorkspace(
        { feature: "claim-jira", repos: "app", issue_id: "SW-10" },
        { build: false },
      );
      assert.ok(
        fx.jiraCalls.some((c) => c.startsWith("POST /rest/api/2/issue/SW-10/transitions")),
        fx.jiraCalls.join("\n"),
      );
    },
    { jira: true, slotsFull: true },
  );
});
