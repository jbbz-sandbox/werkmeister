/** SW-1636: in a fixture run `standards match` reads no tree outside the workspace, as `check --tree` doesn't. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type LogEvent, withReporter } from "werkmeister-core/reporter";
import { run } from "../standards.js";

let tmp: string;
let ws: string;
let printed: string[];
const put = (file: string, domain: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `---\ndomain: ${domain}\nsummary: a module\napplies_to:\n  - '**/*.ts'\n---\n\n# ${domain}\n`,
  );
};

/** What `match` logs, `exit <n>` included, and the domains it prints. */
async function match(args: Record<string, unknown>): Promise<{ log: string; domains: string[] }> {
  const events: LogEvent[] = [];
  printed = [];
  await withReporter({ emit: (e) => events.push(e), passthrough: false }, () =>
    run({ action: "match", ...args }).catch((e: Error) => {
      events.push({ level: "error", msg: e.message } as LogEvent);
    }),
  );
  return {
    log: events.map((e) => ("msg" in e ? e.msg : "")).join("\n"),
    domains: printed.flatMap((p) =>
      (JSON.parse(p).standards as { domain: string }[]).map((s) => s.domain),
    ),
  };
}

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "std-match-")));
  ws = path.join(tmp, "ws");
  put(path.join(ws, "tree/inside.md"), "inside");
  put(path.join(ws, "app/.werkmeister/standards/house.md"), "house");
  put(path.join(tmp, "out/tree/outside.md"), "outside");
  put(path.join(tmp, "out/app/.werkmeister/standards/secret.md"), "secret");
  vi.stubEnv("WERKMEISTER_FIXTURE_WORKSPACE", ws);
  vi.stubEnv("WERKMEISTER_FIXTURE", "1");
  vi.spyOn(console, "log").mockImplementation((s: string) => void printed.push(s));
  vi.spyOn(process, "exit").mockImplementation(((code: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const tree = () => path.join(ws, "tree");

it("takes a --tree and a --repo inside the workspace, and a repo with no standards", async () => {
  expect((await match({ tree: tree() })).domains).toEqual(["inside"]);
  expect((await match({ tree: tree(), repo: path.join(ws, "app") })).domains).toEqual([
    "house",
    "inside",
  ]);
  fs.mkdirSync(path.join(ws, "plain"));
  expect((await match({ tree: tree(), repo: path.join(ws, "plain") })).domains).toEqual(["inside"]);
});

it("refuses a --tree and a --repo outside it", async () => {
  const outsideTree = await match({ tree: path.join(tmp, "out/tree") });
  expect(outsideTree.log).toMatch(/^--tree: .* is not a folder below the workspace.*\nexit 1$/);
  const outsideRepo = await match({ tree: tree(), repo: path.join(tmp, "out/app") });
  expect(outsideRepo.log).toMatch(/^--repo: .* is not a folder below the workspace.*\nexit 1$/);
  expect([...outsideTree.domains, ...outsideRepo.domains]).toEqual([]);
  // The same answer for one with no standards folder, or none at all: it doesn't tell what exists out there.
  for (const repo of ["out", "nowhere"])
    expect((await match({ tree: tree(), repo: path.join(tmp, repo) })).log).toMatch(
      /^--repo: .* is not a folder below the workspace.*\nexit 1$/,
    );
});

it("refuses a tree, or a repo's standards, that a symlink leads out of", async () => {
  fs.symlinkSync(path.join(tmp, "out/tree"), path.join(ws, "tree/linked"));
  expect((await match({ tree: tree() })).log).toMatch(/^--tree: .* holds a symlink.*\nexit 1$/);
  fs.rmSync(path.join(ws, "tree/linked"));
  const std = path.join(ws, "linked/.werkmeister/standards");
  fs.mkdirSync(path.dirname(std), { recursive: true });
  fs.symlinkSync(path.join(tmp, "out/app/.werkmeister/standards"), std);
  const r = await match({ tree: tree(), repo: path.join(ws, "linked") });
  expect(r.log).toMatch(/^--repo: .*\nexit 1$/);
  expect(r.domains).toEqual([]);
});

it("outside a fixture run, still reads any tree and repo", async () => {
  vi.stubEnv("WERKMEISTER_FIXTURE", "");
  const r = await match({ tree: path.join(tmp, "out/tree"), repo: path.join(tmp, "out/app") });
  expect(r.domains).toEqual(["outside", "secret"]);
});
