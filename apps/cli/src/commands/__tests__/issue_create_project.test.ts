import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// `issue create --project <KEY>` files on the site of the project that holds the key: the workspace's own
// project when it holds it, else the specific > catch-all > default rule; two sites holding it is an error.
// Real projects from a temp config; only the tracker's create is a stub, recording where it filed.
const s = vi.hoisted(() => ({
  ws: null as string | null,
  wsProject: "",
  filed: [] as Array<{ project: string; site?: string; key: string }>,
  errors: [] as string[],
}));
vi.mock("../../lib/config.js", () => ({
  error: (m: string) => s.errors.push(m),
  success: () => {},
  info: () => {},
  warn: () => {},
}));
vi.mock("werkmeister-core/gate", () => ({ findWorkspaceRoot: () => s.ws }));
vi.mock("werkmeister-core/workspace_prompts", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/workspace_prompts")>()),
  loadConfigFile: () => ({ project: s.wsProject }),
}));
vi.mock("werkmeister-core/issue_tracker", async (orig) => {
  const real = await orig<typeof import("werkmeister-core/issue_tracker")>();
  return {
    ...real,
    projectTracker: (p: import("werkmeister-core/issue_tracker").Project) => ({
      ...real.projectTracker(p),
      createIssue: async (i: { project: string }) => {
        s.filed.push({ project: p.name, site: p.scope.site, key: i.project });
        return { ref: `${i.project}-1`, type: "Task", url: "u" };
      },
    }),
  };
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "issue-create-project-"));
const CONFIG = path.join(dir, "config.yaml");
process.env.WERKMEISTER_CONFIG_FILE = CONFIG;
const body = path.join(dir, "body.md");
fs.writeFileSync(body, "body");
const config = (projects: string) => fs.writeFileSync(CONFIG, `projects:\n${projects}`);
const jira = (name: string, site: string, key = "", def = false) =>
  `  ${name}:\n    tracker: { id: jira, site: ${site}, email: me@x.dev${key ? `, project: ${key}` : ""} }\n${def ? "    default: true\n" : ""}`;
const SW_DEFAULT = jira("werkmeister", "a.atlassian.net", "SW", true);
const CLIENT = jira("client", "b.atlassian.net");

const { run } = await import("../issue.js");
const create = (project: string) =>
  run({ action: "create", project, type: "task", title: "t", bodyFile: body });

beforeEach(() => {
  Object.assign(s, { ws: null, wsProject: "", filed: [], errors: [] });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
});
afterEach(() => vi.restoreAllMocks());

it("in a workspace whose catch-all project holds the key, files on that project's site", async () => {
  config(SW_DEFAULT + CLIENT);
  Object.assign(s, { ws: "/ws", wsProject: "client" });
  await create("CL");
  expect(s.filed).toEqual([{ project: "client", site: "https://b.atlassian.net", key: "CL" }]);
});

// Re-review: the workspace's catch-all must not beat a project that names the key (werkmeister issues filed from a client workspace).
it("in a catch-all workspace, a key another project names files on that project's site", async () => {
  config(SW_DEFAULT + CLIENT);
  Object.assign(s, { ws: "/ws", wsProject: "client" });
  await create("SW");
  expect(s.filed).toEqual([{ project: "werkmeister", site: "https://a.atlassian.net", key: "SW" }]);
});

it("outside a workspace, a catch-all on a second site beats the default for a key no project names", async () => {
  config(SW_DEFAULT + CLIENT);
  await create("CL");
  expect(s.filed).toEqual([{ project: "client", site: "https://b.atlassian.net", key: "CL" }]);
});

it("the same key on two sites is an error asking for --project <name>; the name then files there", async () => {
  config(jira("alpha", "a.atlassian.net", "CL") + jira("beta", "b.atlassian.net", "CL"));
  await expect(create("CL")).rejects.toThrow(
    /more than one project \(alpha, beta\).*--project <name>/,
  );
  expect(s.filed).toEqual([]);
  await create("beta");
  expect(s.filed).toEqual([{ project: "beta", site: "https://b.atlassian.net", key: "CL" }]);
});

it("a GitHub default and no Jira project: names the missing Jira project, not gh", async () => {
  config("  acme:\n    tracker: { id: github, org: acme }\n    default: true\n");
  await expect(create("CL")).rejects.toThrow("exit 1");
  expect(s.errors.join("\n")).toMatch(/no Jira project holds CL.*werkmeister project add/);
  expect(s.filed).toEqual([]);
});
