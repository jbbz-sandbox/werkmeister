import { expect, it, vi } from "vitest";

vi.mock("werkmeister-core/issue_tracker", () => ({
  ghBin: () => "gh",
  projectTracker: () => ({
    id: "jira",
    label: "Jira",
    checkAuth: async () => {
      throw new Error("config unreadable");
    },
  }),
}));
// The real ~/.werkmeister stays unread.
const projects = vi.hoisted(() => [{ name: "main" }]);
vi.mock("werkmeister-core/projects", () => ({ loadProjects: () => projects }));
const { checkTracker } = await import("../connect.js");

it("a throwing tracker check prints one line and never fails connect", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await expect(checkTracker()).resolves.toBeUndefined();
  expect(log.mock.calls.map((c) => String(c[0]))).toEqual([
    expect.stringContaining("issue tracker · Jira (main) · check failed: config unreadable"),
  ]);
  log.mockRestore();
});

it("no projects: one line naming project add", async () => {
  projects.length = 0;
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await checkTracker();
  expect(log.mock.calls.map((c) => String(c[0]))).toEqual([
    expect.stringContaining("issue tracker · no projects — run: werkmeister project add"),
  ]);
  log.mockRestore();
});
