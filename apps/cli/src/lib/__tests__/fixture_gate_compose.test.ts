/**
 * SW-1367: `--gate` promises demo-lib running for `pr gate`, but only init writes compose.yml, so the
 * gate's setup one-shot re-run of the kept container failed a `start lib` row on every bare `--gate pr gate`.
 */

import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, expect, it } from "vitest";

import { writeFixtureWrapper, writeTempHomeWrapper } from "werkmeister-core/temp_home";

const REPO = path.resolve(import.meta.dirname, "../../../../..");

let tmp: string;
let wrapper: string;

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-gate-compose-")));
  const ws = path.join(tmp, "ws");
  fs.mkdirSync(ws);
  fs.symlinkSync(REPO, path.join(ws, "werkmeister"));
  writeTempHomeWrapper(ws);
  wrapper = writeFixtureWrapper(ws);
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

type Run = { stdout: string; stderr: string; code: number };
const fixture = (args: string[]): Promise<Run> =>
  promisify(execFile)(wrapper, ["--no-wait", ...args], { maxBuffer: 16 * 1024 * 1024 }).then(
    (r) => ({ ...r, code: 0 }),
    (e: Run) => e,
  );
const inits = (out: string) => out.match(/Scanning for git repos/g)?.length ?? 0;

it("--gate pr gate --tests, with no init step, passes with no start lib row", async () => {
  const run = await fixture(["--exec-runs", "--gate", "pr", "gate", "--tests"]);
  expect(run.stdout).not.toMatch(/start lib/);
  expect(run.stdout).toMatch(/app: gate passed/);
  expect(run.stdout).toMatch(/✓ test lib: true → exit 0/);
  expect(run.code, run.stderr).toBe(0);
});

it("a failing lib test still fails the gate", async () => {
  const services = "apps/cli/src/lib/__tests__/fixtures/services-lib-fails.yaml";
  const run = await fixture([
    "--exec-runs",
    "--gate",
    "--services",
    services,
    "pr",
    "gate",
    "--tests",
  ]);
  expect(run.stdout).not.toMatch(/start lib/);
  expect(run.stdout).toMatch(/✗ test lib: false → exit 1/);
  expect(run.code).not.toBe(0);
});

it("--gate with init already first runs init once; without --gate no init runs", async () => {
  const both = await fixture(["--gate", "workspace", "init", "--no-build", "--then", "--version"]);
  expect(both.code, both.stderr).toBe(0);
  const alias = await fixture(["--gate", "ws", "init", "--no-build", "--then", "--version"]);
  expect(inits(alias.stdout + alias.stderr)).toBe(1); // SW-1408: the ws alias counts as init first
  const gateOnly = await fixture(["--gate", "--version"]);
  expect(gateOnly.code, gateOnly.stderr).toBe(0);
  const bare = await fixture(["--version"]);
  expect(bare.code, bare.stderr).toBe(0);
  // init's own line, once per init run: the auto-init adds one only when the steps don't start with init.
  expect([
    inits(both.stdout + both.stderr),
    inits(gateOnly.stdout + gateOnly.stderr),
    inits(bare.stdout + bare.stderr),
  ]).toEqual([1, 1, 0]);
});
