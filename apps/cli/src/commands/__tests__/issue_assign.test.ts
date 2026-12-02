import { afterEach, beforeEach, expect, it, vi } from "vitest";

// SW-1304: `issue assign`. The tracker is a stub: no config file, no network.
const s = vi.hoisted(() => ({
  assigned: [] as string[],
  reject: "",
  held: "",
  errors: [] as string[],
  warned: [] as string[],
  said: [] as string[],
}));
vi.mock("../../lib/config.js", () => ({
  error: (m: string) => s.errors.push(m),
  success: (m: string) => s.said.push(m),
  info: (m: string) => s.said.push(m),
  warn: (m: string) => s.warned.push(m),
}));
vi.mock("werkmeister-core/projects", () => ({ loadProjects: () => [] }));
vi.mock("werkmeister-core/gate", () => ({ findWorkspaceRoot: () => null }));
vi.mock("werkmeister-core/global_config", () => ({ candidateWorkspaceRoots: () => [] }));
vi.mock("werkmeister-core/workspace_prompts", () => ({ loadConfigFile: () => ({}) }));
vi.mock("werkmeister-core/issue_status", () => ({ startIssue: async () => "" }));
vi.mock("werkmeister-core/issue_tracker", () => ({
  defaultProject: () => null,
  issueIdOf: () => "",
  projectOf: () => "",
  trackerById: () => ({}),
  issueBriefing: () => "",
  issueTracker: () => ({
    label: "Jira",
    refExample: "PROJ-123",
    parseRef: (t: string) => /[A-Za-z][A-Za-z0-9]+-\d+/.exec(t)?.[0].toUpperCase() ?? null,
    assignIssue: async (ref: string) => {
      if (ref === s.reject) throw new Error("HTTP 403");
      if (ref === s.held) return { ref, outcome: "kept", assignee: "Alice" };
      s.assigned.push(ref);
      return { ref, outcome: "assigned", assignee: "Me" };
    },
  }),
}));
const { run } = await import("../issue.js");

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  Object.assign(s, { assigned: [], reject: "", held: "", errors: [], warned: [], said: [] });
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
});
afterEach(() => vi.restoreAllMocks());

const assign = (ref: string, to?: string) => run({ action: "assign", ref, to, json: false });

it("assigns each ref and says so", async () => {
  await assign("SW-1 SW-2");
  expect(s.assigned).toEqual(["SW-1", "SW-2"]);
  expect(s.said).toEqual(["Assigned SW-1 to you.", "Assigned SW-2 to you."]);
});

it("an issue someone else holds is reported, not reassigned, and the command still succeeds", async () => {
  s.held = "SW-2";
  await assign("SW-1 SW-2");
  expect(s.assigned).toEqual(["SW-1"]);
  expect(s.warned).toEqual(["SW-2 is held by Alice; left alone."]);
});

it("a bad ref assigns nothing", async () => {
  await expect(assign("SW-1 nope")).rejects.toThrow("exit 1");
  expect(s.assigned).toEqual([]);
  expect(s.errors.join("\n")).toMatch(/'nope' is not a Jira issue ID/);
});

it("--to takes only me", async () => {
  await expect(assign("SW-1", "alice")).rejects.toThrow("exit 1");
  expect(s.assigned).toEqual([]);
  expect(s.errors.join("\n")).toMatch(/--to takes only 'me'/);
});

it("a ref that fails is named, the rest still run, and the exit is 1", async () => {
  s.reject = "SW-1";
  await expect(assign("SW-1 SW-2")).rejects.toThrow("exit 1");
  expect(s.assigned).toEqual(["SW-2"]);
  expect(s.errors.join("\n")).toMatch(/Could not assign SW-1: HTTP 403/);
});

it("--json prints the results", async () => {
  await run({ action: "assign", ref: "SW-1", json: true });
  expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual([
    { ref: "SW-1", outcome: "assigned", assignee: "Me" },
  ]);
});
