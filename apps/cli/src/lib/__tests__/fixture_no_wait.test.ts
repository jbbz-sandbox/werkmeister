/** SW-1628: `--no-wait` anywhere before the werkmeister args, and every whole-file flag reads the workspace's stages/. */

import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { writeFixtureWrapper, writeTempHomeWrapper } from "werkmeister-core/temp_home";

import { run } from "../../commands/fixture.js";
import { parse } from "../fixture_parse.js";

const REPO = path.resolve(import.meta.dirname, "../../../../..");
const OUT = "stages/03_exercise/output";

let tmp: string;
let ws: string;
let wrapper: string;

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-no-wait-")));
  ws = path.join(tmp, "ws");
  fs.mkdirSync(path.join(ws, OUT), { recursive: true });
  fs.symlinkSync(REPO, path.join(ws, "werkmeister"));
  wrapper = writeFixtureWrapper(ws);
  fs.writeFileSync(path.join(ws, OUT, "x.yaml"), "a: 1\n");
  fs.writeFileSync(path.join(tmp, "outside.yaml"), "a: 1\n");
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("--no-wait", () => {
  /** What the wrapper hands with-temp-home: whether it skips the wait, and the CLI's fixture args. */
  const handed = async (...args: string[]) => {
    fs.writeFileSync(
      path.join(path.dirname(wrapper), "with-temp-home"),
      "#!/bin/sh\nprintf '%s\\0' \"$@\"\n",
      {
        mode: 0o755,
      },
    );
    const got = (await promisify(execFile)(wrapper, args)).stdout.split("\0").slice(0, -1);
    return { skips: got[0] === "--no-wait", args: got.slice(got.indexOf("fixture") + 1) };
  };

  it("is taken from any place before the werkmeister args", async () => {
    for (const [args, rest] of [
      [
        ["--no-wait", "--gate", "status"],
        ["--gate", "status"],
      ],
      [
        ["--gate", "--no-wait", "status"],
        ["--gate", "status"],
      ],
      [
        ["--exec-runs", "--no-wait", "--gate", "pr", "gate"],
        ["--exec-runs", "--gate", "pr", "gate"],
      ],
      [
        ["--services", "a b.yaml", "--no-wait", "status"],
        ["--services", "a b.yaml", "status"],
      ],
      [
        ["--services-from", "f", "lib", "--no-wait", "status"],
        ["--services-from", "f", "lib", "status"],
      ],
    ])
      expect(await handed(...(args as string[])), String(args)).toEqual({
        skips: true,
        args: rest,
      });
  });

  it("stays where it is a werkmeister arg or an option's value", async () => {
    for (const args of [
      ["--gate", "pr", "open", "--no-wait"],
      ["--gate", "status", "--then", "pr", "open", "--no-wait"],
      ["--issue-title", "--no-wait", "status"],
      ["--gate", "status", "--then-write", "a", "it's\n--no-wait"],
    ])
      expect(await handed(...args), String(args)).toEqual({ skips: false, args });
  });

  // The ask rules match `--exec-runs` first or right after one --no-wait, and the CLI takes it only first.
  it("never moves a later --exec-runs to the front, past the workspace's ask rules", async () => {
    expect((await handed("--no-wait", "--no-wait", "--exec-runs", "status")).args[0]).toBe(
      "--no-wait",
    );
    expect((await handed("--gate", "--no-wait", "--exec-runs", "status")).args[0]).toBe("--gate");
  });

  it("knows how many values each option the parser reads takes", async () => {
    const source = fs.readFileSync(path.join(import.meta.dirname, "../fixture_parse.ts"), "utf8");
    const loop = source.slice(0, source.indexOf("else break;"));
    const options = [
      ...new Set([...loop.matchAll(/a === "(--[a-z-]+)"/g)].map((m) => m[1] as string)),
    ];
    expect(options.length).toBeGreaterThan(40);
    for (const o of options) {
      // --bare is a flag of its own: the parser reads it as one only when *o* didn't take it as a value.
      const values = [0, 1, 2].find((n) => {
        const r = parse([o, ...Array<string>(n).fill("v"), "--bare", "status"], tmp);
        return !("bad" in r) && r.opts.bare && r.steps[0]?.[0 as never] === "status";
      });
      // An option that refuses "v" still takes one value: only the flags parse with none.
      const n = o === "--services-from" ? 2 : (values ?? 1);
      const before = [o, ...Array<string>(n).fill("v")];
      expect(await handed(...before, "--no-wait", "status"), o).toEqual({
        skips: true,
        args: [...before, "status"],
      });
    }
  });

  it("skips the wait in a real run, given after another option", async () => {
    writeTempHomeWrapper(ws);
    const { stdout } = await promisify(execFile)(wrapper, ["--bare", "--no-wait", "--version"]);
    expect(stdout).toMatch(/^\d+\.\d+\.\d+/m);
  });
});

describe("a file under the workspace's stages/", () => {
  beforeEach(() => vi.stubEnv("WERKMEISTER_FIXTURE_WORKSPACE", ws));
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["--services", "services"],
    ["--fragment", "fragment"],
    ["--change-base", "changeBase"],
    ["--change-branch", "changeBranch"],
    ["--fragment-change", "fragmentChange"],
  ])("%s takes one, and none outside the workspace", (flag, key) => {
    for (const p of [`${OUT}/x.yaml`, path.join(ws, OUT, "x.yaml")])
      expect(parse([flag, p, "status"]).opts, p).toMatchObject({ [key]: "a: 1\n" });
    for (const p of ["../outside.yaml", path.join(tmp, "outside.yaml")])
      expect(parse([flag, p, "status"]), p).toMatchObject({ bad: flag });
  });
});

it("--help says where --no-wait goes and where a file may be", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await run(["--help"]);
  const help = String(log.mock.calls[0]?.[0]);
  log.mockRestore();
  expect(help).toMatch(/^--no-wait: .*anywhere before the werkmeister args/m);
  expect(help).toMatch(/^--services, --fragment, .*stages\/<stage>\/output/m);
});
