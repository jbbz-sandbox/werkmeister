/** SW-1445: `werkmeister standards check --tree <dir>` checks that tree, not the configured one or the repos' own. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type LogEvent, withReporter } from "werkmeister-core/reporter";
import { execAsync } from "../../lib/__tests__/helpers/exec_async.js";
import { run } from "../standards.js";

/** Built by turbo before `test`; build it first when running vitest directly. */
const MAIN = path.resolve(fileURLToPath(import.meta.url), "../../../../dist/main.js");

let tmp: string;
const MODULE = (domain: string) =>
  `---\ndomain: ${domain}\nsummary: a module\napplies_to:\n  - '**/*.ts'\n---\n\n# ${domain}\n`;
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true });
  fs.writeFileSync(path.join(tmp, file), text);
};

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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "std-tree-"));
  put(
    "config.yaml",
    `version: 1\npaths:\n  repos_root: ${tmp}/repos\noverrides:\n  standards_dir: ${tmp}/configured\n  services_yaml: ${tmp}/services.yaml\n`,
  );
  put("services.yaml", "services: {}\n");
  // Both broken, so a check that reads either of them can't pass.
  put("configured/broken.md", "---\nsummary: no domain\n---\n");
  put("repos/app/.werkmeister/standards/other.md", MODULE("wrong"));
  fs.mkdirSync(path.join(tmp, "repos/app/.git"));
  put("branch/demo.md", MODULE("demo"));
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

it("passes a good tree while the configured one is broken", async () => {
  const tree = path.join(tmp, "branch");
  expect(await check({ tree })).toBe(`${tree} is well-formed (1 standard module(s) checked).`);
  expect(await check({})).toMatch(/exit 1$/);
});

it("fails a tree with a broken module, naming it", async () => {
  put("branch/new.md", MODULE("misnamed"));
  const out = await check({ tree: path.join(tmp, "branch") });
  expect(out).toMatch(
    /branch has 1 problem\(s\):\n {2}- .*new\.md: `domain: misnamed` does not match/,
  );
  expect(out).toMatch(/exit 1$/);
});

it("passes when a service or a repo names the repo's own standard, and fails one no tree has", async () => {
  const tree = path.join(tmp, "branch");
  put("repos/app/.werkmeister/standards/house.md", MODULE("house"));
  for (const names of [
    "services:\n  web:\n    standards: [house]\n",
    "services: {}\nrepos:\n  app:\n    standards: [house]\n",
  ]) {
    put("services.yaml", names);
    expect(await check({ tree })).toBe(`${tree} is well-formed (1 standard module(s) checked).`);
    put("services.yaml", names.replace("house", "nowhere"));
    expect(await check({ tree })).toMatch(/unknown standard 'nowhere'.*\nexit 1$/);
  }
});

it("in the fixture, takes a tree in the workspace only", async () => {
  // In a worktree, which the fixture's file flags took before SW-1241 too.
  const app = path.join(tmp, "ws/code/app");
  put("ws/code/app/tree/demo/STANDARD.md", MODULE("demo"));
  fs.mkdirSync(path.join(app, ".git"));
  fs.symlinkSync(path.join(tmp, "branch"), path.join(app, "out"));
  vi.stubEnv("WERKMEISTER_FIXTURE", "1");
  vi.stubEnv("WERKMEISTER_FIXTURE_WORKSPACE", path.join(tmp, "ws"));
  expect(await check({ tree: path.join(app, "tree") })).toMatch(/is well-formed/);
  for (const tree of [path.join(tmp, "branch"), path.join(app, "out"), path.join(tmp, "none")])
    expect(await check({ tree })).toMatch(/not a folder below the workspace/);
  put("host/private-name.md", "x\n");
  fs.symlinkSync(path.join(tmp, "host"), path.join(app, "tree/demo/references"));
  const out = await check({ tree: path.join(app, "tree") });
  expect(out).toMatch(/holds a symlink/);
  expect(out).not.toMatch(/private-name/);
});

// On the built CLI: a walk that follows the links blocks its process, so only a child can be stopped.
it("in the fixture, refuses a tree whose symlinks loop", async () => {
  put("ws/std/service/STANDARD.md", MODULE("service"));
  const x = path.join(tmp, "ws/std/service/x");
  fs.mkdirSync(x);
  for (const name of ["a", "b"]) fs.symlinkSync("..", path.join(x, name));
  const res = await execAsync(process.execPath, [MAIN, "standards", "check", "--tree", "std"], {
    cwd: path.join(tmp, "ws"),
    env: {
      ...process.env,
      HOME: tmp,
      WERKMEISTER_FIXTURE: "1",
      WERKMEISTER_FIXTURE_WORKSPACE: path.join(tmp, "ws"),
    },
    timeout: 60_000,
    killSignal: "SIGKILL",
  });
  expect(res.stdout).toMatch(/std holds a symlink, which could lead out of the workspace/);
  expect(res.status).toBe(1);
});

it("fails a folder that is missing or holds no modules, and still refuses --repo", async () => {
  expect(await check({ tree: path.join(tmp, "none") })).toMatch(
    /none is not a standards tree\nexit 1/,
  );
  expect(await check({ tree: path.join(tmp, "repos") })).toMatch(/no standard modules found/);
  expect(await check({ repo: tmp })).toMatch(/--repo and file arguments are for/);
});
