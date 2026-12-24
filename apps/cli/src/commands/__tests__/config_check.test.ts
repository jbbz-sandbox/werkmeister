/**
 * `config --check`'s closing line (SW-162) points at `--write` only when a
 * problem it lists is one `--write` fixes.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("werkmeister-core/global_config", () => ({
  load: () => ({}),
  check: vi.fn(),
  loadWorkspaceRepo: vi.fn(() => ""),
}));
vi.mock("werkmeister-core/machine_setup", () => ({ workspaceRepoProblems: vi.fn(() => []) }));
// The real ~/.werkmeister stays unread, and no Jira is called.
vi.mock("werkmeister-core/projects", () => ({ loadProjects: () => [{ name: "ps" }] }));
vi.mock("werkmeister-core/workflow_check", () => ({
  workflowProblems: vi.fn(async () => ({ problems: [], notes: [] })),
}));
vi.mock("werkmeister-core/migrate", () => ({
  PROJECTS_UP_TO_DATE: "nothing to migrate",
  projectsStep: vi.fn(() => ({
    label: "config projects",
    ok: true,
    changed: false,
    detail: "nothing to migrate",
  })),
}));

import { check, loadWorkspaceRepo } from "werkmeister-core/global_config";
import { workspaceRepoProblems } from "werkmeister-core/machine_setup";
import { projectsStep } from "werkmeister-core/migrate";
import { withReporter } from "werkmeister-core/reporter";
import { workflowProblems } from "werkmeister-core/workflow_check";
import { run } from "../config.js";
import { makeRecorder } from "./helpers/recorder.js";

let out: string;
beforeEach(() => {
  out = "";
  const capture = (...a: unknown[]) => {
    out += `${a.join(" ")}\n`;
  };
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
  vi.spyOn(process, "exit").mockImplementation(((code: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
});
afterEach(() => vi.restoreAllMocks());

/** `config --check`, with the reporter's lines (the closing warn) added to *out*. */
async function checkRun() {
  const { lines, reporter } = makeRecorder();
  try {
    await withReporter(reporter, () => run({ check: true }));
  } finally {
    out += lines.join("\n");
  }
}

it("names --write when a problem is one it fixes", async () => {
  vi.mocked(check).mockReturnValue([
    "/h/env.sh is stale — run `werkmeister machine config --write` to regenerate",
  ]);
  await expect(checkRun()).rejects.toThrow("exit 1");
  expect(out).toContain("run `werkmeister machine config --write` to converge");
});

it("fails on a workspace repo problem and lists it (SW-1365)", async () => {
  vi.mocked(check).mockReturnValue([]);
  vi.mocked(loadWorkspaceRepo).mockReturnValue("acme/typo");
  vi.mocked(workspaceRepoProblems).mockReturnValue(["acme/typo is not a repository gh can see"]);
  await expect(checkRun()).rejects.toThrow("exit 1");
  expect(out).toContain("acme/typo is not a repository gh can see");
  expect(vi.mocked(workspaceRepoProblems).mock.calls[0][1]).toBe("acme/typo");
});

it("does not name --write when no problem is one it fixes", async () => {
  vi.mocked(check).mockReturnValue([
    "paths.repos_root does not exist: /custom/repos — create it, or set another with `werkmeister machine config --repos-root <path>`",
  ]);
  await expect(checkRun()).rejects.toThrow("exit 1");
  expect(out).not.toContain("to converge");
  expect(out).toContain("problems `--write` does not fix");
});

it("a projects note for the person is shown but does not fail the check", async () => {
  vi.mocked(check).mockReturnValue([]);
  vi.mocked(projectsStep).mockReturnValueOnce({
    label: "config projects",
    ok: true,
    changed: false,
    detail: "kept JIRA_API_TOKEN: it differs from JIRA_API_TOKEN_X",
  });
  await checkRun();
  expect(out).toContain("kept JIRA_API_TOKEN");
  expect(out).not.toContain("config --write");
});

it("a projects change still to write fails the check and names --write", async () => {
  vi.mocked(check).mockReturnValue([]);
  vi.mocked(projectsStep).mockReturnValueOnce({
    label: "config projects",
    ok: true,
    changed: true,
    detail: "would remove jira:",
  });
  await expect(checkRun()).rejects.toThrow("exit 1");
  expect(out).toContain("would remove jira:");
  expect(out).toContain("run `werkmeister machine config --write` to converge");
});

it("a projects step that fails (a main conflict) fails the check, without the --write hint", async () => {
  vi.mocked(check).mockReturnValue([]);
  vi.mocked(projectsStep).mockReturnValueOnce({
    label: "config projects",
    ok: false,
    changed: false,
    detail: "projects.main is not the old jira tracker; rename it, then re-run",
  });
  await expect(checkRun()).rejects.toThrow("exit 1");
  expect(out).toContain("projects.main is not the old jira tracker");
  expect(out).not.toContain("config --write");
});

it("a status or column Jira lacks fails the check, without the --write hint (SW-926)", async () => {
  vi.mocked(check).mockReturnValue([]);
  vi.mocked(workflowProblems).mockResolvedValueOnce({
    problems: [
      'projects.ps: issue_statuses.in_review "In Review" is not a status in Jira project PS (it has: To Do, In Progress, Done) — set it to one of those, or to null to skip that point',
    ],
    notes: [],
  });
  await expect(checkRun()).rejects.toThrow("exit 1");
  expect(out).toContain('✗ projects.ps: issue_statuses.in_review "In Review"');
  expect(out).toContain("problems `--write` does not fix");
});

it("a workflow check that could not run (no token) is a line, not a failure (SW-926)", async () => {
  vi.mocked(check).mockReturnValue([]);
  vi.mocked(workflowProblems).mockResolvedValueOnce({
    problems: [],
    notes: ["projects.ps: workflow not checked: no Jira API token for https://ps.atlassian.net"],
  });
  await checkRun();
  expect(out).toContain("workflow not checked: no Jira API token");
  expect(out).toContain("Global werkmeister config is in order.");
});
