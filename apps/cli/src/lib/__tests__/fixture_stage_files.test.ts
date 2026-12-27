/** SW-1280: `--workspace-field` seeds a workspace.yml field, and evidence files under the workspace's stages/ are read where they are. */

import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { writeFixtureWrapper, writeTempHomeWrapper } from "werkmeister-core/temp_home";
import YAML from "yaml";

import { parse, run } from "../../commands/fixture.js";

const REPO = path.resolve(import.meta.dirname, "../../../../..");
const OUT = "stages/03_exercise/output";

let tmp: string;
let ws: string;
let wrapper: string;

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-stages-")));
  ws = path.join(tmp, "ws");
  fs.mkdirSync(path.join(ws, OUT), { recursive: true });
  fs.symlinkSync(REPO, path.join(ws, "werkmeister"));
  writeTempHomeWrapper(ws);
  wrapper = writeFixtureWrapper(ws);
  fs.writeFileSync(path.join(ws, OUT, "ws.yml"), "issue_id: SW-1\nmodel: sonnet\n");
  fs.writeFileSync(path.join(ws, OUT, "budget.yaml"), "budget:\n  host_load: 0.01\n");
  fs.writeFileSync(
    path.join(ws, OUT, "running.tsv"),
    "holder\tholder\t2026-11-13T00:00:00Z\t0\t6000000000\n",
  );
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

type Run = { stdout: string; stderr: string; code: number };
const fixture = (args: string[]): Promise<Run> =>
  promisify(execFile)(wrapper, ["--no-wait", ...args], { maxBuffer: 16 * 1024 * 1024 }).then(
    (r) => ({ ...r, code: 0 }),
    (e: Run) => e,
  );

/** What `run()` prints first for a refused *argv*, which must exit 2. */
async function refusal(argv: string[]): Promise<string> {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await run([...argv, "--version"]);
    expect(process.exitCode, argv.join(" ")).toBe(2);
    return String(error.mock.calls[0]?.[0]);
  } finally {
    error.mockRestore();
    process.exitCode = 0;
  }
}

describe("--workspace-field", () => {
  it("issue_id with --jira moves that ticket on the fake Jira", async () => {
    const r = await fixture(["--jira", "--workspace-field", "issue_id=SW-595", "issue", "start"]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout.split("--- jira calls")[1]).toMatch(
      /POST \/rest\/api\/2\/issue\/SW-595\/transitions/,
    );
    // The version check would ask the real GitHub or npm.
    expect(r.stdout + r.stderr).toMatch(/CLI: not checked in a fixture run/);
  });

  it("repeats, keeps YAML types and wins over a stages/ --workspace file, in the fixture's workspace.yml", async () => {
    const yml = ".werkmeister/workspace.yml";
    const r = await fixture([
      ...["--workspace-field", "issue_id=SW-595", "--workspace-field", "autonomous=true"],
      ...["--workspace-field", "labels=[a, b]", "--workspace", `${OUT}/ws.yml`],
      ...["--print", yml, "--version"],
    ]);
    expect(r.code, r.stderr).toBe(0);
    const seeded = r.stdout.split(`--- ${yml}\n`)[1]?.split("\n--- ")[0] ?? "";
    expect(YAML.parse(seeded)).toMatchObject({
      issue_id: "SW-595",
      autonomous: true,
      labels: ["a", "b"],
      model: "sonnet",
    });
  });

  it("takes the last value of a repeated key, and any = in a value", () => {
    const r = parse([
      ...["--workspace-field", "task=a", "--workspace-field", "task=b=c", "issue", "start"],
    ]);
    expect(r.opts?.workspace).toEqual({ task: "b=c" });
    expect(r.steps).toEqual([["issue", "start"]]);
  });

  it("refuses a key outside --workspace's allowlist, and what is not one YAML scalar or list", async () => {
    for (const key of ["feature", "harness", "__proto__"])
      expect(await refusal(["--workspace-field", `${key}=x`])).toContain(
        `--workspace may not set ${key}: only `,
      );
    for (const bad of [
      "issue_id",
      "=SW-2",
      "",
      "labels=[a",
      "description=fix: x",
      "task=fix #12",
      "task=",
    ])
      expect(await refusal(["--workspace-field", bad]), bad).toMatch(
        /^--workspace-field: <key>=<value>/,
      );
  });
});

describe("file flags under the workspace's stages/", () => {
  beforeEach(() => vi.stubEnv("WERKMEISTER_FIXTURE_WORKSPACE", ws));
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["--workspace", "ws.yml", { workspace: { issue_id: "SW-1", model: "sonnet" } }],
    ["--config", "budget.yaml", { config: { budget: { host_load: 0.01 } } }],
    ["--running", "running.tsv", { containers: [{ feature: "holder", nanoCpus: 6e9 }] }],
  ])("%s takes one, relative to the workspace or absolute", (flag, name, want) => {
    for (const p of [`${OUT}/${name}`, path.join(ws, OUT, name)])
      expect(parse([flag, p, "budget", "status"]).opts, p).toMatchObject(want);
  });

  it("refuses a path that leaves stages/, naming where it may be", async () => {
    fs.writeFileSync(path.join(ws, "outside.yml"), "model: opus\n");
    fs.symlinkSync(path.join(ws, "outside.yml"), path.join(ws, OUT, "link.yml"));
    for (const p of [
      "outside.yml",
      "stages/../outside.yml",
      `${OUT}/link.yml`,
      path.join(ws, "outside.yml"),
    ])
      for (const flag of ["--workspace", "--config", "--running"])
        expect(await refusal([flag, p]), `${flag} ${p}`).toMatch(
          /^--\w+: a file under the worktree or the workspace's stages\//,
        );
    expect(await refusal(["--workspace", path.join(ws, "outside.yml")])).toContain(
      path.join(ws, "stages"),
    );
  });

  it("refuses every file when stages/ is itself a symlink", () => {
    const linked = path.join(tmp, "linked");
    fs.mkdirSync(linked);
    fs.symlinkSync(path.join(ws, "stages"), path.join(linked, "stages"));
    vi.stubEnv("WERKMEISTER_FIXTURE_WORKSPACE", linked);
    expect(parse(["--workspace", `${OUT}/ws.yml`, "status"])).toMatchObject({ bad: "--workspace" });
  });

  it("leaves the other file flags to the worktrees", () => {
    expect(parse(["--services", path.join(ws, OUT, "ws.yml"), "status"])).toMatchObject({
      bad: "--services",
    });
  });

  it("refuses a relative path that a worktree holds too", () => {
    const app = path.join(tmp, "two", "code", "app");
    for (const dir of [app, path.join(tmp, "two")]) {
      fs.mkdirSync(path.join(dir, "stages"), { recursive: true });
      fs.writeFileSync(path.join(dir, "stages", "x.yml"), "model: opus\n");
    }
    fs.mkdirSync(path.join(app, ".git"));
    vi.stubEnv("WERKMEISTER_FIXTURE_WORKSPACE", path.join(tmp, "two"));
    expect(parse(["--workspace", "stages/x.yml", "status"])).toEqual({
      bad: "--workspace",
      matches: [path.join(app, "stages/x.yml"), path.join(tmp, "two", "stages/x.yml")],
    });
  });
});
