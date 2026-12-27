import { afterEach, beforeEach, expect, it, vi } from "vitest";

// SW-432: `issue create --relates`. The project and its tracker are stubs: no config file, no network.
const s = vi.hoisted(() => ({
  created: 0,
  links: [] as Array<[string, string, string?]>,
  failLink: "",
  errors: [] as string[],
  said: [] as string[],
  warned: [] as string[],
  body: "body",
  // SW-1588: the project's repos and board, the workspace, and what placing the issue wrote.
  repos: [] as string[],
  board: undefined as { id: string; ready: string } | undefined,
  ws: null as string | null,
  wsConfig: {} as Record<string, unknown>,
  components: [] as string[],
  ranked: [] as unknown[],
  failRank: false,
  badRegistry: false,
}));
vi.mock("../../lib/config.js", () => ({
  error: (m: string) => s.errors.push(m),
  success: (m: string) => s.said.push(m),
  warn: (m: string) => s.warned.push(m),
}));
vi.mock("node:fs", async (orig) => ({
  ...(await orig<typeof import("node:fs")>()),
  readFileSync: () => s.body,
}));
vi.mock("werkmeister-core/config", () => ({
  isFixture: () => false,
  loadReposConfig: () => {
    if (s.badRegistry) throw new Error("bad indentation\n  at line 3");
    return {
      app: {
        components: {
          gate: { description: "d", paths: ["src/gate.ts"] },
          docs: { description: "d", paths: ["docs"] },
        },
      },
    };
  },
}));
// One Jira project holds SW: --project SW files through its tracker, the stub below.
vi.mock("werkmeister-core/projects", () => ({
  loadProjects: () => [
    {
      name: "sw",
      tracker: "jira",
      scope: { site: "https://x", project: "SW" },
      default: true,
      repos: s.repos,
      board: s.board,
    },
  ],
  isCatchAll: () => false,
}));
vi.mock("werkmeister-core/gate", () => ({ findWorkspaceRoot: () => s.ws }));
vi.mock("werkmeister-core/global_config", () => ({ candidateWorkspaceRoots: () => [] }));
vi.mock("werkmeister-core/workspace_prompts", () => ({
  loadConfigFile: () => s.wsConfig,
  readAutonomous: () => false,
}));
vi.mock("werkmeister-core/issue_status", () => ({ startIssue: async () => "" }));
vi.mock("werkmeister-core/issue_tracker", async (orig) => ({
  ...(({ ProjectError, resolveProject }) => ({ ProjectError, resolveProject }))(
    await orig<typeof import("werkmeister-core/issue_tracker")>(),
  ),
  defaultProject: () => null,
  issueIdOf: () => "",
  projectOf: (cfg: { project?: string }) => cfg?.project ?? "",
  trackerById: () => ({}),
  issueBriefing: () => "",
  projectTracker: () => ({
    label: "Jira",
    refExample: "PROJ-123",
    // The real Jira pattern is unanchored (jira.ts KEY_RE); the command must not rely on it.
    parseRef: (t: string) => /[A-Za-z][A-Za-z0-9]+-\d+/.exec(t)?.[0].toUpperCase() ?? null,
    createIssue: async () => {
      s.created++;
      return { ref: "SW-13", type: "Task", url: "https://x/browse/SW-13" };
    },
    linkIssue: async (ref: string, to: string, kind: string) => {
      if (to === s.failLink) throw new Error("HTTP 404");
      s.links.push(kind === "relates" ? [ref, to] : [ref, to, kind]);
    },
    fetchIssue: async (ref: string) => ({ ref, type: "Task", priority: "Medium" }),
    updateIssue: async (_ref: string, u: { component?: string }) => {
      s.components.push(u.component ?? "");
    },
    listOpen: async () => [{ ref: "SW-1", statusCategory: "new", priority: "Medium" }],
    rankIssue: async (...a: unknown[]) => {
      if (s.failRank) throw new Error("SW-13 did not move after 4 tries");
      s.ranked.push(a);
    },
    url: () => null,
  }),
}));
const { run } = await import("../issue.js");

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  Object.assign(s, { created: 0, links: [], failLink: "", errors: [], said: [], warned: [] });
  Object.assign(s, { body: "body", repos: [], board: undefined, ws: null, wsConfig: {} });
  Object.assign(s, { components: [], ranked: [], failRank: false, badRegistry: false });
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
});
afterEach(() => vi.restoreAllMocks());

const create = (relates?: string[], more: Record<string, unknown> = {}) =>
  run({
    ...more,
    action: "create",
    project: "SW",
    type: "task",
    title: "t",
    bodyFile: "-",
    relates,
  });

it("links the new issue to each --relates key and prints each link", async () => {
  await create(["SW-292", "sw-263"]);
  expect(log).toHaveBeenCalledWith("https://x/browse/SW-13");
  expect(s.links).toEqual([
    ["SW-13", "SW-292"],
    ["SW-13", "SW-263"],
  ]);
  expect(s.said).toEqual([
    "Created SW-13 (Task).",
    "Linked SW-13 relates to SW-292.",
    "Linked SW-13 relates to SW-263.",
  ]);
});

it("a bad --relates key files nothing", async () => {
  await expect(create(["SW-292", "nope"])).rejects.toThrow("exit 1");
  expect(s.created).toBe(0);
  expect(s.errors.join("\n")).toMatch(/--relates 'nope' is not a Jira issue ID/);
});

it.each(["SW-29x", "SW-292,SW-263", " SW-1 x"])(
  "--relates '%s' is not one key: files nothing",
  async (bad) => {
    await expect(create([bad])).rejects.toThrow("exit 1");
    expect(s.created).toBe(0);
    expect(s.errors.join("\n")).toContain(`--relates '${bad}' is not a Jira issue ID`);
  },
);

it("a refused link still prints the new key, then exits 1 naming both", async () => {
  s.failLink = "SW-263";
  await expect(create(["SW-292", "SW-263"])).rejects.toThrow("exit 1");
  expect(log).toHaveBeenCalledWith("https://x/browse/SW-13");
  expect(s.links).toEqual([["SW-13", "SW-292"]]);
  expect(s.errors.join("\n")).toMatch(/Created SW-13, but could not link it to SW-263: HTTP 404/);
});

it("without --relates nothing is linked", async () => {
  await create();
  expect(s.created).toBe(1);
  expect(s.links).toEqual([]);
});

// SW-1588: the new issue is placed: component, rank, group.
const BOARD = { id: "7", ready: "Ready" };

it("sets the component its files belong to and ranks it on the project's board", async () => {
  Object.assign(s, { repos: ["app"], board: BOARD, body: "Fix `src/gate.ts:12`." });
  await create();
  expect(s.components).toEqual(["gate"]);
  expect(s.ranked).toEqual([["SW-13", { after: "SW-1" }]]);
  expect(s.said).toEqual([
    "Created SW-13 (Task).",
    "Component: gate (from src/gate.ts).",
    "Ranked SW-13 just below SW-1.",
  ]);
  expect(s.warned).toEqual(["Not grouped: no open gate feature group."]);
  s.warned.length = 0;
  await create(undefined, { group: false });
  expect(s.warned).toEqual([]);
});

it("--component wins over the files; a name the list lacks files nothing", async () => {
  Object.assign(s, { repos: ["app"], body: "Fix `src/gate.ts`." });
  await create(undefined, { component: "docs" });
  expect(s.components).toEqual(["docs"]);
  await expect(create(undefined, { component: "gates" })).rejects.toThrow("exit 1");
  expect(s.created).toBe(1);
  expect(s.errors.join()).toContain(
    "--component 'gates' is not one of this project's: gate, docs.",
  );
});

it("the workspace's repos give the list only when it is this project's workspace", async () => {
  Object.assign(s, { ws: "/ws", wsConfig: { project: "sw", repos: "app" } });
  await expect(create(undefined, { component: "nope" })).rejects.toThrow("exit 1");
  // Another project's workspace: its components say nothing about SW, so Jira checks the name.
  s.wsConfig = { project: "client", repos: "app" };
  await create(undefined, { component: "nope" });
  expect(s.components).toEqual(["nope"]);
});

it("--blocks and --blocked-by link in the right direction", async () => {
  await create(["SW-3"], { blocks: ["SW-1"], blockedBy: ["SW-2"] });
  expect(s.links).toEqual([
    ["SW-13", "SW-3"],
    ["SW-13", "SW-1", "blocks"],
    ["SW-2", "SW-13", "blocks"],
  ]);
  expect(s.said.slice(2)).toEqual(["Linked SW-13 blocks SW-1.", "Linked SW-2 blocks SW-13."]);
});

it.each([
  [{ blocks: ["nope"] }, /--blocks 'nope' is not a Jira issue ID/],
  [{ blockedBy: ["SW-1,SW-2"] }, /--blocked-by 'SW-1,SW-2' is not/],
  [{ blocks: ["SW-1"], blockedBy: ["sw-1"] }, /SW-1 is in both --blocks and --blocked-by/],
])("%o files nothing", async (more, why) => {
  await expect(create(undefined, more)).rejects.toThrow("exit 1");
  expect(s.created).toBe(0);
  expect(s.errors.join()).toMatch(why);
});

it("a body that depends on an issue needs --blocked-by for it", async () => {
  s.body = "Depends on SW-2.";
  await expect(create()).rejects.toThrow("exit 1");
  expect(s.created).toBe(0);
  expect(s.errors.join()).toContain("pass --blocked-by SW-2");
  await create(undefined, { blockedBy: ["SW-2"] });
  expect(s.created).toBe(1);
});

it("a broken services.yaml costs the component, not the ticket", async () => {
  Object.assign(s, { repos: ["app"], badRegistry: true });
  await create();
  expect(s.created).toBe(1);
  expect(s.warned).toContain("No component: could not read services.yaml: bad indentation.");
  await create(undefined, { component: "gate" });
  expect(s.components).toEqual(["gate"]);
});

it("a placement that fails is a warning: the issue stays filed, exit 0", async () => {
  Object.assign(s, { board: BOARD, failRank: true });
  await create();
  expect(s.created).toBe(1);
  expect(s.errors).toEqual([]);
  expect(s.warned).toEqual([
    "No component: no component list for this project; pass --component.",
    "Not placed: SW-13 did not move after 4 tries. /next-wave will ask about it.",
  ]);
});
