/** SW-1216: `--then-anyway` runs its step after a failure; a plain `--then` still stops. `--help` lists every option. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { run } from "../../commands/fixture.js";
import { BAD_HINT } from "../fixture_hints.js";

const argv1 = process.argv[1] as string;
let tmp: string;
let ran: string;
let out: string;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-anyway-")));
  ran = path.join(tmp, "ran");
  fs.writeFileSync(ran, "");
  // Stands in for the CLI each step spawns: logs its args and exits with the last one.
  const cli = path.join(tmp, "cli.mjs");
  fs.writeFileSync(
    cli,
    `import fs from "node:fs";\nconst a = process.argv.slice(2);\nfs.appendFileSync(${JSON.stringify(ran)}, a.join(" ") + "\\n");\nprocess.exit(Number(a.at(-1)));\n`,
  );
  process.argv[1] = cli;
  out = "";
  const add = (s: unknown) => {
    out += `${s}\n`;
  };
  vi.spyOn(console, "log").mockImplementation(add);
  vi.spyOn(process.stdout, "write").mockImplementation((s) => {
    out += s;
    return true;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  process.argv[1] = argv1;
  process.exitCode = 0;
  fs.rmSync(tmp, { recursive: true, force: true });
});

it.each([
  // After a failure only a --then-anyway step runs, and the last step's code is the run's.
  ["a 0 --then b 3 --then c 0 --then-anyway d 0", ["a 0", "b 3", "d 0"], 0],
  ["a 3 --then-anyway b 0 --then c 4", ["a 3", "b 0", "c 4"], 4],
  ["a 0 --then-anyway b 5", ["a 0", "b 5"], 5],
])("%s", async (args, steps, code) => {
  await run(args.split(" "), null);
  expect(fs.readFileSync(ran, "utf8").trim().split("\n")).toEqual(steps);
  expect(process.exitCode).toBe(code);
  for (const s of steps) expect(out).toContain(`--- exit ${s.at(-1)}: ${s}\n`);
});

it("a plain --then after a failing step still stops, and prints no exit lines", async () => {
  await run("a 3 --then b 0".split(" "), null);
  expect(fs.readFileSync(ran, "utf8")).toBe("a 3\n");
  expect(process.exitCode).toBe(3);
  expect(out).not.toContain("--- exit");
});

it("a --then-anyway with no args is refused like an empty --then", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await run("a 0 --then-anyway".split(" "), null);
  expect(process.exitCode).toBe(2);
  expect(String(error.mock.calls.at(-1)?.[0])).toMatch(/^usage: /);
  expect(fs.readFileSync(ran, "utf8")).toBe("");
});

it("--help prints the usage and each option's hint, and runs nothing", async () => {
  await run(["--help"], null);
  expect(out).toMatch(/^usage: with-fixture-workspace .*--then-anyway <werkmeister args>/);
  for (const hint of Object.values(BAD_HINT)) expect(out).toContain(hint);
  expect(fs.readFileSync(ran, "utf8")).toBe("");
});
