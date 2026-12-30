/** SW-1698: `standards check` refuses a shared projects.yaml the loader would refuse, before it merges. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type LogEvent, withReporter } from "werkmeister-core/reporter";
import { run } from "../standards.js";

let tmp: string;
/** A tree with one good module and *projects* as its shared file (null: none). */
const makeTree = (name: string, projects: string | null) => {
  const tree = path.join(tmp, name);
  fs.mkdirSync(path.join(tree, ".werkmeister"), { recursive: true });
  fs.writeFileSync(
    path.join(tree, "demo.md"),
    "---\ndomain: demo\nsummary: a module\napplies_to:\n  - '**/*.ts'\n---\n\n# Demo\n",
  );
  if (projects !== null)
    fs.writeFileSync(path.join(tree, ".werkmeister", "projects.yaml"), projects);
  return tree;
};
const JIRA = `projects:
  sw:
    tracker: { id: jira, site: acme.atlassian.net, project: SW }
`;

async function check(args: Record<string, unknown>): Promise<string> {
  const events: LogEvent[] = [];
  await withReporter({ emit: (e) => events.push(e), passthrough: false }, () =>
    run({ action: "check", ...args }).catch((e: Error) => {
      events.push({ level: "error", msg: e.message } as LogEvent);
    }),
  );
  return events.map((e) => ("msg" in e ? e.msg : "")).join("\n");
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "std-check-projects-"));
  fs.mkdirSync(path.join(tmp, "repos"));
  fs.writeFileSync(
    path.join(tmp, "config.yaml"),
    `version: 1\npaths:\n  repos_root: ${tmp}/repos\noverrides:\n  standards_dir: ${tmp}/configured\n  services_yaml: ${tmp}/services.yaml\n`,
  );
  fs.writeFileSync(path.join(tmp, "services.yaml"), "services: {}\n");
  vi.stubEnv("WERKMEISTER_CONFIG_FILE", path.join(tmp, "config.yaml"));
  vi.spyOn(process, "exit").mockImplementation(((code: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const BAD = [
  ["an email", "    owner: someone@example.com\n", "projects.sw.owner", "someone@example.com"],
  ["a default", "    default: yes-this-one\n", "projects.sw.default", "yes-this-one"],
  ["a secret-looking key", "    api_token: hunter2\n", "projects.sw.api_token", "hunter2"],
] as const;

it.each(BAD)("--tree fails on %s, naming it and not its value", async (_, line, key, value) => {
  makeTree("configured", JIRA);
  const out = await check({ tree: makeTree("branch", JIRA + line) });
  expect(out).toContain(path.join("branch", ".werkmeister", "projects.yaml"));
  expect(out).toContain(key);
  expect(out).not.toContain(value);
  expect(out).toMatch(/exit 1$/);
});

it("fails on the configured folder's file without --tree", async () => {
  makeTree("configured", `${JIRA}    owner: someone@example.com\n`);
  const out = await check({});
  expect(out).toContain("projects.sw.owner");
  expect(out).not.toContain("someone@example.com");
  expect(out).toMatch(/exit 1$/);
});

it("passes a shared Jira entry with no email, and a tree with no projects.yaml", async () => {
  // Refused, so a --tree check that read the configured file would fail.
  makeTree("configured", `${JIRA}    owner: someone@example.com\n`);
  for (const [name, projects] of [
    ["jira", JIRA],
    ["none", null],
  ] as const) {
    const tree = makeTree(name, projects);
    expect(await check({ tree })).toBe(`${tree} is well-formed (1 standard module(s) checked).`);
  }
});
