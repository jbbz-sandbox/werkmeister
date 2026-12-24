import { expect, it, vi } from "vitest";

// SW-926: after a passing Jira sign-in, connect prints the workflow check's lines and never fails.
const s = vi.hoisted(() => ({ ok: true }));
vi.mock("werkmeister-core/issue_tracker", () => ({
  ghBin: () => "gh",
  projectTracker: () => ({
    id: "jira",
    label: "Jira",
    checkAuth: async () =>
      s.ok ? { ok: true, who: "me", fix: "" } : { ok: false, reason: "no API token", fix: "x" },
  }),
}));
// The real ~/.werkmeister stays unread, and no Jira is called.
vi.mock("werkmeister-core/projects", () => ({ loadProjects: () => [{ name: "ps" }] }));
vi.mock("werkmeister-core/workflow_check", () => ({
  workflowProblems: vi.fn(async () => ({
    problems: [
      'projects.ps: issue_statuses.in_review "In Review" is not a status in Jira project PS',
    ],
    notes: ["projects.ps: board not checked: HTTP 404"],
  })),
}));
const { workflowProblems } = await import("werkmeister-core/workflow_check");
const { checkTracker } = await import("../connect.js");

async function lines(): Promise<string[]> {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await expect(checkTracker()).resolves.toBeUndefined();
  const out = log.mock.calls.map((c) => String(c[0]));
  log.mockRestore();
  return out;
}

it("prints each workflow problem and note under the tracker line", async () => {
  expect(await lines()).toEqual([
    expect.stringContaining("issue tracker · Jira (ps) · ok (me)"),
    expect.stringContaining(
      'issue tracker · Jira (ps) · projects.ps: issue_statuses.in_review "In Review"',
    ),
    expect.stringContaining("issue tracker · Jira (ps) · projects.ps: board not checked"),
  ]);
  expect(vi.mocked(workflowProblems)).toHaveBeenCalledWith({ name: "ps" });
});

it("does not check the workflow when sign-in fails", async () => {
  s.ok = false;
  vi.mocked(workflowProblems).mockClear();
  expect(await lines()).toHaveLength(1);
  expect(vi.mocked(workflowProblems)).not.toHaveBeenCalled();
});
