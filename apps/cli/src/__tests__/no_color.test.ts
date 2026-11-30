/**
 * SW-1132: no ANSI codes on a pipe unless FORCE_COLOR asks for them. Runs the built CLI with
 * a piped stdout against a bare temp HOME and a stub-only PATH; `pr status` outside a
 * workspace fails on the CLI's error path, which prints in red on a terminal.
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, expect, it } from "vitest";

const MAIN = path.resolve(fileURLToPath(import.meta.url), "../../../dist/main.js");
const run = promisify(execFile);
// No Docker engine, host daemon or crontab: a dead socket and URL, and the temp-HOME marker.
const isolated = (home: string) => ({
  DOCKER_HOST: "unix:///nonexistent/w9r-test.sock",
  WERKMEISTER_HOST: "http://127.0.0.1:65535",
  WERKMEISTER_TEMP_HOME: home,
});
const home = fs.mkdtempSync(path.join(os.tmpdir(), "no-color-"));
fs.mkdirSync(path.join(home, "stub"));
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

async function output(env: Record<string, string>): Promise<string> {
  const r = await run(process.execPath, [MAIN, "pr", "status"], {
    cwd: home,
    env: { ...isolated(home), PATH: path.join(home, "stub"), HOME: home, ...env },
  }).catch((e: { stdout: string; stderr: string }) => e);
  return r.stdout + r.stderr;
}

it("a piped run prints no ANSI codes", async () => {
  const out = await output({});
  expect(out).toContain("Not inside a workspace");
  expect(out).not.toContain("\x1b[");
});

it("FORCE_COLOR=1 turns colour back on for a pipe", async () => {
  expect(await output({ FORCE_COLOR: "1" })).toContain("\x1b[31m");
});

it("NO_COLOR=1 prints no ANSI codes", async () => {
  expect(await output({ NO_COLOR: "1" })).not.toContain("\x1b[");
});
