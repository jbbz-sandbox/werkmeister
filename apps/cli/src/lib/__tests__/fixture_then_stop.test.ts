/** SW-859: `--then-stop <feature>` takes a `--running` feature away, so a later step can start what waited for its room. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { run } from "../../commands/fixture.js";
import { parse } from "../fixture_parse.js";

const argv1 = process.argv[1] as string;
const row = (feature: string) => `${feature}\t${feature}\t2026-11-13T00:00:00Z\t0\t6000000000\n`;
let wt: string;
let seen: string;

beforeEach(() => {
  wt = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-stop-")));
  seen = path.join(wt, "seen");
  fs.writeFileSync(path.join(wt, "running.tsv"), row("holder") + row("holder-two"));
  // Stands in for the CLI: the features the fake docker shows it, as the scheduler asks.
  const cli = path.join(wt, "cli.mjs");
  fs.writeFileSync(
    cli,
    `import { execFileSync } from "node:child_process";
import fs from "node:fs";
const out = execFileSync(process.env.WERKMEISTER_DOCKER_BIN, ["inspect", "--format", "{{.HostConfig.NanoCPUs}}"], { encoding: "utf8" });
fs.appendFileSync(${JSON.stringify(seen)}, out.split("\\n").filter(Boolean).map((l) => l.split("\\t")[0]).join(",") + "\\n");
`,
  );
  process.argv[1] = cli;
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.argv[1] = argv1;
  process.exitCode = 0;
  fs.rmSync(wt, { recursive: true, force: true });
});

it("the steps after it no longer see that feature, and only that one goes", async () => {
  await run("--running running.tsv one --then-stop holder --then two".split(" "), wt);
  expect(fs.readFileSync(seen, "utf8")).toBe("holder,holder-two\nholder-two\n");
  expect(process.exitCode).toBe(0);
});

it("refuses a feature that is not running, before any step", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await run("--running running.tsv one --then-stop other --then two".split(" "), wt);
  expect(process.exitCode).toBe(2);
  expect(error.mock.calls[0]?.[0]).toBe("--then-stop other: no such feature in the --running file");
  expect(fs.existsSync(seen)).toBe(false);
});

it("takes one feature, then --then or the end", async () => {
  expect(parse(["one", "--then-stop", "holder", "two"], wt)).toEqual({ bad: "--then-stop" });
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await run("--running running.tsv one --then-stop holder two".split(" "), wt);
  expect(error.mock.calls[0]?.[0]).toMatch(/^--then-stop: <feature>/);
});
