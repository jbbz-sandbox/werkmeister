import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The projects, the workspace around CWD and the tracker are stubs: no config file, no network.
const s = vi.hoisted(() => ({
  projects: [] as Array<{ name: string; tracker?: string; board?: { id: string; ready: string } }>,
  workspace: null as string | null,
  wsProject: "",
  asked: [] as Array<{ project?: string; board?: unknown }>,
  ready: null as null | Array<Record<string, unknown>>,
  errors: [] as string[],
}));
vi.mock("../../lib/config.js", () => ({
  error: (m: string) => s.errors.push(m),
  success: () => {},
  warn: () => {},
}));
vi.mock("werkmeister-core/projects", () => ({ loadProjects: () => s.projects }));
vi.mock("werkmeister-core/gate", () => ({ findWorkspaceRoot: () => s.workspace }));
vi.mock("werkmeister-core/global_config", () => ({ candidateWorkspaceRoots: () => [] }));
vi.mock("werkmeister-core/workspace_prompts", () => ({ loadConfigFile: () => ({}) }));
// The real issuePosition; issueStatuses is GitHub's defaults, since the config is a stub.
vi.mock("werkmeister-core/issue_status", async (real) => ({
  startIssue: async () => "",
  issuePosition: (await real<typeof import("werkmeister-core/issue_status")>()).issuePosition,
  issueStatuses: () => ({
    in_progress: "status: in progress",
    in_review: "status: in review",
    merged: null,
    done: "closed",
    abandoned: "not planned",
  }),
}));
vi.mock("werkmeister-core/issue_tracker", () => ({
  defaultProject: () => null,
  issueIdOf: () => "",
  projectOf: () => s.wsProject,
  trackerById: () => ({}),
  issueBriefing: () => "",
  issueTracker: () => ({ id: "github" }),
  projectTracker: (p: { name: string }) => ({
    listReady: async (board?: unknown) => {
      s.asked.push({ project: p.name, board });
      return s.ready ?? [{ ref: "acme/web#9", status: "Ready", title: "nine" }];
    },
  }),
}));
const { run } = await import("../issue.js");

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  Object.assign(s, {
    projects: [],
    workspace: null,
    wsProject: "",
    asked: [],
    ready: null,
    errors: [],
  });
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
});
afterEach(() => vi.restoreAllMocks());

const board = { id: "3", ready: "Ready" };

it("--json prints the project's ready list, read from its board", async () => {
  s.projects = [{ name: "acme", board }, { name: "werkmeister" }];
  await run({ action: "ready", project: "acme", json: true });
  expect(s.asked).toEqual([{ project: "acme", board }]);
  expect(JSON.parse(String(log.mock.calls[0][0]))).toEqual([
    { ref: "acme/web#9", status: "Ready", title: "nine" },
  ]);
});

it("no projects: exit 1 naming where to add one", async () => {
  await expect(run({ action: "ready", json: true })).rejects.toThrow("exit 1");
  expect(s.errors.join("\n")).toMatch(
    /no project: add one under projects: in ~\/\.werkmeister\/config\.yaml/,
  );
});

it("inside a workspace, the project defaults to the workspace's", async () => {
  s.projects = [{ name: "acme", board }, { name: "werkmeister" }];
  s.workspace = "/ws";
  s.wsProject = "werkmeister";
  await run({ action: "ready", project: null });
  expect(s.asked).toEqual([{ project: "werkmeister", board: undefined }]);
  expect(log.mock.calls.map((c) => c[0])).toEqual(["acme/web#9  Ready  nine"]);
});

// SW-1320: another machine's workspace holds an in-progress or in-review issue.
it("no board: in-progress and in-review issues are left out", async () => {
  s.projects = [{ name: "acme" }];
  s.ready = [
    { ref: "acme/web#1", status: "Open", labels: [] },
    { ref: "acme/web#2", status: "Open", labels: ["status: in progress"] },
    { ref: "acme/web#3", status: "Open", labels: ["bug", "status: in review"] },
    { ref: "SW-4", status: "Doing", statusCategory: "indeterminate" },
  ];
  await run({ action: "ready", project: "acme", json: true });
  expect(JSON.parse(String(log.mock.calls[0][0])).map((i: { ref: string }) => i.ref)).toEqual([
    "acme/web#1",
  ]);
});

// SW-1323: a claim on GitHub adds the label but leaves the card in the board's ready column.
it("a GitHub board leaves out a ready card another workspace holds", async () => {
  s.projects = [{ name: "acme", tracker: "github", board }];
  s.ready = [
    { ref: "acme/web#2", status: "Ready", labels: ["status: in progress"] },
    { ref: "acme/web#3", status: "Ready", labels: ["bug"] },
  ];
  await run({ action: "ready", project: "acme", json: true });
  expect(JSON.parse(String(log.mock.calls[0][0])).map((i: { ref: string }) => i.ref)).toEqual([
    "acme/web#3",
  ]);
});

it("a Jira board lists its ready column as given: a claim moves the issue out of it", async () => {
  s.projects = [{ name: "acme", tracker: "jira", board }];
  s.ready = [{ ref: "SW-2", status: "Selected", statusCategory: "indeterminate" }];
  await run({ action: "ready", project: "acme", json: true });
  expect(JSON.parse(String(log.mock.calls[0][0]))).toHaveLength(1);
});

it("several projects and none picked: exit 1 listing them", async () => {
  s.projects = [{ name: "acme" }, { name: "werkmeister" }];
  await expect(run({ action: "ready" })).rejects.toThrow("exit 1");
  expect(s.errors.join("\n")).toMatch(/pass --project \(one of: acme, werkmeister\)/);
});
