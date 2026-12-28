/**
 * `werkmeister standards check` fails only on an archetype some service uses
 * (SW-1446): a registry default whose module this checkout lacks yet warns and
 * exits 0. Runs the real checkStandards against a temp config, never ~/.werkmeister.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, type MockInstance, vi } from "vitest";
import { type LogEvent, withReporter } from "werkmeister-core/reporter";
import { run } from "../standards.js";

let tmp: string;
let exit: MockInstance<typeof process.exit>;

function setup(service: string, archetype = "newbie:\n    standards: [missing]"): void {
  const tree = path.join(tmp, "standards");
  const repos = path.join(tmp, "repos");
  fs.mkdirSync(tree);
  fs.mkdirSync(repos);
  fs.writeFileSync(
    path.join(tree, "demo.md"),
    "---\ndomain: demo\nsummary: a well-formed module\napplies_to:\n  - '**/*.ts'\n---\n\n# Demo\n",
  );
  fs.writeFileSync(
    path.join(tmp, "config.yaml"),
    // services_yaml pinned: the override beats a WERKMEISTER_SERVICES_YAML exported by env.sh.
    `version: 1\npaths:\n  repos_root: ${repos}\noverrides:\n  standards_dir: ${tree}\n  services_yaml: ${path.join(tmp, "services.yaml")}\n`,
  );
  fs.writeFileSync(
    path.join(tmp, "services.yaml"),
    `archetypes:\n  ${archetype}\nservices:\n  web:\n${service}`,
  );
}

async function check(): Promise<LogEvent[]> {
  const events: LogEvent[] = [];
  await withReporter({ emit: (e) => events.push(e), passthrough: false }, () => run({}));
  return events;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "std-check-"));
  process.env.WERKMEISTER_CONFIG_FILE = path.join(tmp, "config.yaml");
  exit = vi.spyOn(process, "exit").mockImplementation(((code: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.WERKMEISTER_CONFIG_FILE;
  fs.rmSync(tmp, { recursive: true, force: true });
});

it("warns about an unused archetype's missing module and exits 0", async () => {
  setup("    type: api\n");
  const events = await check();
  expect(exit).not.toHaveBeenCalled();
  const warns = events.filter((e) => e.level === "warn").map((e) => ("msg" in e ? e.msg : ""));
  expect(warns).toHaveLength(1);
  expect(warns[0]).toContain("archetype 'newbie'");
  expect(warns[0]).toContain("'missing'");
  expect(events.some((e) => e.level === "ok")).toBe(true);
});

it("fails when a service uses the archetype", async () => {
  setup("    archetype: newbie\n");
  await expect(check()).rejects.toThrow("exit 1");
});

it("warns and exits 0 when a used built-in archetype's default is missing (SW-1631)", async () => {
  setup("    archetype: node-tool\n", "node-tool:\n    standards: [demo, security]");
  const events = await check();
  expect(exit).not.toHaveBeenCalled();
  const warns = events.filter((e) => e.level === "warn").map((e) => ("msg" in e ? e.msg : ""));
  expect(warns).toEqual([expect.stringContaining("update your standards checkout")]);
});

/** `standards match` with a universal module, a service-like one and the stdout it prints. */
async function match(args: Record<string, unknown>): Promise<Record<string, any>> {
  const tree = path.join(tmp, "standards");
  fs.writeFileSync(
    path.join(tree, "base.md"),
    "---\ndomain: base\nuniversal: 1\nsummary: everything\napplies_to:\n  - '**/*'\n---\n",
  );
  fs.writeFileSync(
    path.join(tree, "svc.md"),
    "---\ndomain: svc\nsummary: services\napplies_to:\n  - '**/api/**'\n  - '**/*.service.ts'\n---\n",
  );
  const out = vi.spyOn(console, "log").mockImplementation(() => {});
  await withReporter({ emit: () => {}, passthrough: false }, () =>
    run({ action: "match", ...args }),
  );
  return JSON.parse(String(out.mock.calls[0][0]));
}

it("match lists non-universal standards and the domains each file matches", async () => {
  setup("    type: api\n");
  const res = await match({
    files: ["apps/x/api/a.ts", "apps/werkmeister-dashboard/src/lib/browser-ui.ts"],
  });
  expect(res.tree).toBe(path.join(tmp, "standards"));
  expect(res.standards.map((s: { domain: string }) => s.domain)).toEqual(["demo", "svc"]);
  expect(res.files["apps/x/api/a.ts"]).toEqual(["demo", "svc"]);
  expect(res.files["apps/werkmeister-dashboard/src/lib/browser-ui.ts"]).toEqual(["demo"]);
});

it("match --tree reads the given tree and --repo merges a repo tree", async () => {
  setup("    type: api\n");
  const other = path.join(tmp, "other");
  fs.mkdirSync(other);
  fs.renameSync(path.join(tmp, "standards"), path.join(other, "standards"));
  fs.mkdirSync(path.join(tmp, "standards"));
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(path.join(repo, ".werkmeister", "standards"), { recursive: true });
  fs.writeFileSync(
    path.join(repo, ".werkmeister", "standards", "local.md"),
    "---\ndomain: local\nsummary: repo only\napplies_to:\n  - '**/lib/**'\n---\n",
  );
  const out = vi.spyOn(console, "log").mockImplementation(() => {});
  await withReporter({ emit: () => {}, passthrough: false }, () =>
    run({
      action: "match",
      tree: path.join(other, "standards"),
      repo,
      files: ["src/lib/x.ts"],
    }),
  );
  const res = JSON.parse(String(out.mock.calls[0][0]));
  expect(res.tree).toBe(path.join(other, "standards"));
  expect(res.repo_tree).toBe(path.join(repo, ".werkmeister", "standards"));
  const local = res.standards.find((s: { domain: string }) => s.domain === "local");
  expect(local.repo).toBe("repo");
  expect(res.files["src/lib/x.ts"]).toEqual(["demo", "local"]);
});

it("match exits 1 on a missing tree and prints no JSON", async () => {
  setup("    type: api\n");
  const out = vi.spyOn(console, "log").mockImplementation(() => {});
  const events: LogEvent[] = [];
  await expect(
    withReporter({ emit: (e) => events.push(e), passthrough: false }, () =>
      run({ action: "match", tree: path.join(tmp, "nope"), files: [] }),
    ),
  ).rejects.toThrow("exit 1");
  expect(events.some((e) => e.level === "error")).toBe(true);
  expect(out).not.toHaveBeenCalled();
});

it("match covers a repo-root file the way the gate does (its path carries the repo folder)", async () => {
  setup("    type: api\n");
  fs.writeFileSync(
    path.join(tmp, "standards", "entry.md"),
    "---\ndomain: entry\nsummary: entry files\napplies_to:\n  - '**/server.ts'\n---\n",
  );
  const res = await match({ files: ["server.ts"] });
  expect(res.files["server.ts"]).toContain("entry");
});

it("check refuses match's --tree instead of checking the configured tree", async () => {
  setup("    type: api\n");
  await expect(
    withReporter({ emit: () => {}, passthrough: false }, () =>
      run({ action: "check", tree: path.join(tmp, "other"), files: [] }),
    ),
  ).rejects.toThrow("exit 1");
});
