/** SW-1241: every file flag takes a file anywhere in the workspace the wrapper names, but none of its secrets. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { parse } from "../../commands/fixture.js";

let tmp: string;
let ws: string;
const SECRETS = [
  ".env",
  ".env.api",
  ".werkmeister/token",
  // Init writes the token into this one on `harness: cursor`.
  ".cursor/mcp.json",
  ".git/config",
  "code/x/.env",
];
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-anywhere-")));
  ws = path.join(tmp, "ws");
  fs.mkdirSync(path.join(ws, "code/app/.git"), { recursive: true });
  put(path.join(ws, ".werkmeister/fixture/x.yaml"), "model: opus\n");
  put(path.join(ws, "stages/03_x/output/x.yaml"), "model: opus\n");
  put(path.join(ws, "stages/03_x/output/flow/workflow.yaml"), "version: 1\n");
  put(path.join(ws, "stages/03_x/output/flow/stages/a.md"), "a\n");
  put(path.join(tmp, "host.yaml"), "model: opus\n");
  for (const secret of SECRETS) put(path.join(ws, secret), "secret: 1\n");
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => vi.stubEnv("WERKMEISTER_FIXTURE_WORKSPACE", ws));
afterEach(() => vi.unstubAllEnvs());

const FLAGS = {
  "--services": "services",
  "--workspace": "workspace",
  "--config": "config",
  "--fragment": "fragment",
  "--fragment-change": "fragmentChange",
  "--change-base": "changeBase",
  "--change-branch": "changeBranch",
  "--issue-body": "issueBody",
} as const;

it("each takes one, relative to the workspace or absolute", () => {
  for (const [flag, key] of Object.entries(FLAGS))
    for (const dir of [".werkmeister/fixture", "stages/03_x/output"])
      for (const p of [`${dir}/x.yaml`, path.join(ws, dir, "x.yaml")])
        expect(parse([flag, p, "status"]).opts?.[key], `${flag} ${p}`).toBeTruthy();
  const flow = parse(["--workflow", "stages/03_x/output/flow", "status"]).opts?.workflow;
  expect(flow?.files).toEqual({ "workflow.yaml": "version: 1\n", "stages/a.md": "a\n" });
});

it("each refuses a path outside the workspace", () => {
  fs.symlinkSync(path.join(tmp, "host.yaml"), path.join(ws, "out.yaml"));
  for (const flag of Object.keys(FLAGS))
    for (const p of [path.join(tmp, "host.yaml"), "../host.yaml", "out.yaml"])
      expect(parse([flag, p, "status"]), `${flag} ${p}`).toMatchObject({ bad: flag });
});

it("each refuses an .env*, a .git and the token, through a symlink too", () => {
  fs.symlinkSync(path.join(ws, ".env"), path.join(ws, "innocent.yaml"));
  for (const flag of Object.keys(FLAGS))
    for (const p of [...SECRETS, path.join(ws, ".env.api"), "innocent.yaml"])
      expect(parse([flag, p, "status"]), `${flag} ${p}`).toMatchObject({ bad: flag });
});

it("refuses the running build's own .env, where a container mounts that worktree outside the workspace", () => {
  const app = path.join(tmp, "app");
  put(path.join(app, ".env"), "secret: 1\n");
  put(path.join(app, "ok.yaml"), "model: opus\n");
  const argv1 = process.argv[1] as string;
  process.argv[1] = path.join(app, "apps/cli/dist/main.js");
  try {
    expect(parse(["--services", "ok.yaml", "status"], app).opts?.services).toBeTruthy();
    expect(parse(["--services", ".env", "status"], app)).toMatchObject({ bad: "--services" });
  } finally {
    process.argv[1] = argv1;
  }
});

it("a workflow folder can't bring one in through a symlink", () => {
  const flow = path.join(ws, "flows/leak");
  put(path.join(flow, "workflow.yaml"), "version: 1\n");
  fs.mkdirSync(path.join(flow, "stages"));
  fs.symlinkSync(path.join(ws, ".env"), path.join(flow, "stages/a.md"));
  expect(parse(["--workflow", "flows/leak", "status"])).toMatchObject({ bad: "--workflow" });
  fs.symlinkSync("token", path.join(ws, ".werkmeister/workflow.yaml"));
  expect(parse(["--workflow", ".werkmeister", "status"])).toMatchObject({ bad: "--workflow" });
});
