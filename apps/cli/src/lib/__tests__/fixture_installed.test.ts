/**
 * SW-1166: in a workspace with no werkmeister worktree the generated script runs the installed CLI,
 * and its file flags read the workspace's own worktrees.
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
let app: string;
let home: string;
let scratch: string;
let wrapper: string;
let bin: string;

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-installed-")));
  const ws = path.join(tmp, "ws");
  app = path.join(ws, "code", "shop");
  fs.mkdirSync(path.join(app, ".git"), { recursive: true });
  // An app repo's own apps/cli is no werkmeister build.
  fs.mkdirSync(path.join(app, "apps", "cli", "dist"), { recursive: true });
  fs.writeFileSync(path.join(app, "apps", "cli", "dist", "main.js"), "process.exit(9);\n");
  fs.cpSync(
    path.join(import.meta.dirname, "fixtures", "workflows"),
    path.join(app, ".werkmeister", "workflows"),
    { recursive: true },
  );
  fs.writeFileSync(
    path.join(app, ".werkmeister", "services.yaml"),
    "services:\n  lib:\n    type: cli\n    path: packages/lib\n    test: 'true'\n",
  );
  writeTempHomeWrapper(ws);
  wrapper = writeFixtureWrapper(ws);
  // The installed CLI: this build, reached through PATH as a dev link is.
  bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  fs.symlinkSync(path.join(REPO, "apps", "cli", "werkmeister"), path.join(bin, "werkmeister"));
  home = path.join(tmp, "home");
  fs.mkdirSync(home);
  scratch = path.join(tmp, "tmp");
  fs.mkdirSync(scratch);
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const harness = (args: string[]) =>
  promisify(execFile)(wrapper, ["--no-wait", ...args], {
    env: { ...process.env, HOME: home, TMPDIR: scratch, PATH: `${bin}:${process.env.PATH}` },
    maxBuffer: 16 * 1024 * 1024,
  }).then(
    (r) => ({ code: 0, out: r.stdout + r.stderr }),
    (e: { code: number; stdout: string; stderr: string }) => ({
      code: e.code,
      out: e.stdout + e.stderr,
    }),
  );

const files = (dir: string) => fs.readdirSync(dir, { recursive: true }).sort();

/** The one path *re* captures is in the run's temp HOME, and nothing is left in it, the caller's HOME or the worktree. */
function expectOnlyTempHome(out: string, re: RegExp, before: unknown) {
  const written = re.exec(out)?.[1];
  expect(written, out).toBeDefined();
  expect(path.relative(scratch, written as string)).toMatch(/^tmp\.[^/]+\/werkmeister-fixture-/);
  expect(fs.readdirSync(home)).toEqual([]);
  expect(fs.readdirSync(scratch)).toEqual([]);
  expect(files(app)).toEqual(before);
}

it("proves an app repo's own workflow: init, then skills check is fresh", async () => {
  const before = files(app);
  const r = await harness([
    "--workflow",
    ".werkmeister/workflows/review",
    "workspace",
    "init",
    "--no-build",
    "--then",
    "skills",
    "check",
  ]);
  expect(r.code, r.out).toBe(0);
  expect(r.out).toMatch(/Context layer fresh \(icm\)/);
  expectOnlyTempHome(r.out, /Generated compose \(template\): (\S+)/, before);
}, 120_000);

it("proves an app repo's own services.yaml fragment, given by absolute path", async () => {
  const before = files(app);
  const r = await harness([
    "--fragment",
    path.join(app, ".werkmeister", "services.yaml"),
    "registry",
    "sync",
  ]);
  expect(r.code, r.out).toBe(0);
  expect(r.out).toMatch(/generated \S+ from 1 fragment/);
  expectOnlyTempHome(r.out, /generated (\S+) from 1 fragment/, before);
}, 120_000);

it("refuses a file outside the workspace by name, the installed CLI's own checkout included, and the workspace's .env", async () => {
  const own = path.join(REPO, "apps", "cli", "package.json");
  const secret = path.join(tmp, "secret.yml");
  const env = path.join(tmp, "ws", ".env");
  for (const file of [secret, env]) fs.writeFileSync(file, "a: caller-secret\n");
  for (const file of [own, secret, env]) {
    const r = await harness(["--services", file, "--version"]);
    expect(r.code, r.out).toBe(2);
    expect(r.out).toContain(`${file} is not one under ${app} or ${path.join(tmp, "ws")} `);
    expect(r.out).not.toMatch(/caller-secret/);
  }
}, 120_000);
