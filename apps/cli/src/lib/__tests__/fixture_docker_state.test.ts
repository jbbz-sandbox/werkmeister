/** SW-1652: a fixture gate over the budget starts, stops and skips services as the fake docker's own state says. */

import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, expect, it } from "vitest";
import { writeFixtureWrapper, writeTempHomeWrapper } from "werkmeister-core/temp_home";

const REPO = path.resolve(import.meta.dirname, "../../../../..");
const OUT = "stages/03_exercise/output";

let tmp: string;
let wrapper: string;

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-docker-state-")));
  const ws = path.join(tmp, "ws");
  fs.mkdirSync(path.join(ws, OUT), { recursive: true });
  fs.symlinkSync(REPO, path.join(ws, "werkmeister"));
  writeTempHomeWrapper(ws);
  wrapper = writeFixtureWrapper(ws);
  const put = (name: string, text: string) => fs.writeFileSync(path.join(ws, OUT, name), text);
  put("budget.yaml", "budget: { cpus: 3 }\n");
  put("demo.tsv", "demo\tdemo\t2026-11-13T00:00:00Z\t0\t2000000000\n");
  put(
    "lib.yaml",
    `services:
  lib: { type: cli, repo: app, path: packages/lib, test: "echo lib", cpus: "2" }
repos:
  app: { services: [lib] }
`,
  );
  put(
    "both.yaml",
    `services:
  lib: { type: cli, repo: app, path: packages/lib, test: "echo lib", cpus: "2" }
  tool: { type: cli, repo: app, path: packages/tool, test: "echo tool", cpus: "2" }
repos:
  app:
    services: [lib, tool]
    path_mappings: { packages/lib: [lib, tool] }
`,
  );
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

type Run = { stdout: string; stderr: string; code: number };
const gate = (services: string, steps: string[]): Promise<Run & { docker: string[] }> =>
  promisify(execFile)(
    wrapper,
    [
      ...["--no-wait", "--gate", "--config", `${OUT}/budget.yaml`],
      ...["--services", `${OUT}/${services}`, "--running", `${OUT}/demo.tsv`],
      ...steps,
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  ).then(
    (r) => ({ ...r, code: 0, docker: calls(r.stdout) }),
    (e: Run) => ({ ...e, docker: calls(e.stdout) }),
  );
/** The starts, stops and test rows among the printed docker calls. */
const calls = (stdout: string) =>
  (stdout.split("--- docker calls\n")[1] ?? "").split("\n").flatMap((l) => {
    const up = /^compose .* up .* (\S+)$/.exec(l);
    return up ? [`up ${up[1]}`] : /^(stop|exec) /.test(l) ? [l] : [];
  });

it("a gate over the budget starts one service, stops it and starts the next", async () => {
  const init = ["workspace", "init", "--no-build", "--services", "lib,tool"];
  const stopped = [...init, "--then-stop", "demo", "--then"];
  const r = await gate("both.yaml", [...stopped, "pr", "gate", "--tests"]);
  expect(r.code, r.stdout + r.stderr).toBe(0);
  expect(r.docker).toEqual([
    "up lib",
    "exec demo-lib echo lib",
    "stop demo-lib",
    "up tool",
    "exec demo-tool echo tool",
    "stop demo-tool",
  ]);
});

it("the workspace's own --running container is not started again", async () => {
  const r = await gate("lib.yaml", ["pr", "gate", "--tests"]);
  expect(r.code, r.stdout + r.stderr).toBe(0);
  expect(r.docker.filter((c) => c.startsWith("stop"))).toEqual([]);
  expect(r.docker).toContain("exec demo-lib echo lib");
});

/** What `feature stop demo` says; with no init before it, it knows `demo`'s slot only from the fake Engine's label. */
const stopDemo = (...options: string[]) =>
  promisify(execFile)(wrapper, [
    ...["--no-wait", "--running", `${OUT}/demo.tsv`, ...options],
    ...["feature", "stop", "demo"],
  ]).then(
    (r) => r.stdout + r.stderr,
    (e: Run) => e.stdout + e.stderr,
  );

it("a --running row of demo has the first slot no --queue waiter leases", async () => {
  expect(await stopDemo("--queue", "head:5")).toContain("Stopping containers for 'demo' (slot 2)");
});

it("under --slots-full demo has no slot, so nothing of it is up", async () => {
  expect(await stopDemo("--slots-full")).toContain("'demo' is not running (no slot allocated)");
});
