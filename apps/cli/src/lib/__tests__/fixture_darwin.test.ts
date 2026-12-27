/** SW-1254: `--platform darwin --mac-load <n>` reaches each step's CLI, and never the fixture's own setup. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { run } from "../../commands/fixture.js";

const argv1 = process.argv[1] as string;
let tmp: string;
let seen: string;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-darwin-")));
  seen = path.join(tmp, "seen");
  // Stands in for the CLI: what it, and a node process it starts, read as the platform and load.
  const cli = path.join(tmp, "cli.mjs");
  fs.writeFileSync(
    cli,
    `import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os, { loadavg } from "node:os";
const child = execFileSync(process.execPath, ["-p", "process.platform"], { encoding: "utf8" }).trim();
fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify([process.argv[2], process.platform, os.loadavg()[0], loadavg()[2], child]) + "\\n");
`,
  );
  process.argv[1] = cli;
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.argv[1] = argv1;
  process.exitCode = 0;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const lines = () =>
  fs
    .readFileSync(seen, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

it("each step reads darwin and the load; the automatic init and a child process don't", async () => {
  await run("--platform darwin --mac-load 50.5 --gate one --then two".split(" "), null);
  const [init, one, two] = lines();
  expect(init.slice(0, 2)).toEqual(["workspace", process.platform]);
  expect(init[2]).not.toBe(50.5);
  expect(one).toEqual(["one", "darwin", 50.5, 50.5, process.platform]);
  expect(two).toEqual(["two", "darwin", 50.5, 50.5, process.platform]);
});

it("the load defaults to 0, and the caller's own variable turns nothing on", async () => {
  await run("--platform darwin one".split(" "), null);
  vi.stubEnv("WERKMEISTER_FIXTURE_MAC_LOAD", "50.5");
  await run(["two"], null);
  const [one, two] = lines();
  expect(one.slice(0, 4)).toEqual(["one", "darwin", 0, 0]);
  expect(two[1]).toBe(process.platform);
  expect(two[2]).not.toBe(50.5);
});

it.each([
  ["--platform linux one", /^--platform: only darwin/],
  ["--platform darwin --mac-load -1 one", /^--mac-load: /],
  ["--platform darwin --mac-load 1;x one", /^--mac-load: /],
  ["--mac-load 5 one", /^--mac-load needs --platform darwin$/],
])("refuses %s", async (args, message) => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await run(args.split(" "), null);
  expect(process.exitCode).toBe(2);
  expect(error.mock.calls[0]?.[0]).toMatch(message);
  expect(fs.existsSync(seen)).toBe(false);
});
