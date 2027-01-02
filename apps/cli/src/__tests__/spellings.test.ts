/**
 * SW-186: every command's old spelling parses to the args it always did (pinned by
 * the snapshot), and its noun-group spelling parses to the same args.
 *
 * Driven through `__parse`, which stops after commander and prints the command and
 * namespace, so no case touches docker, a workspace or the tracker.
 *
 * SW-754: the CASES table runs in one `__parse --batch` process. The cold-start cases (SW-445,
 * SW-216, SW-459, below) each start their own process, so the single-set path and real exit
 * codes stay covered.
 */
import { execFile } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const CLI_DIR = path.resolve(fileURLToPath(import.meta.url), "../../..");
/** Built by the `test` script; a cold `tsx src/main.ts` per case transpiles the whole CLI each time (#206). */
const MAIN = path.join(CLI_DIR, "dist/main.js");

const run = promisify(execFile);

// Async: 56 sync cases never yield the worker's event loop, and past 60 s vitest's RPC times out.
// Killed 10 s before vitest's 180 s testTimeout: a case that outlived its timeout ran toMatchSnapshot
// under the next case and wrote a duplicate ` 2` entry, dirtying the worktree (SW-567).
async function parse(argv: string[]) {
  const res = await run(process.execPath, [MAIN, "__parse", ...argv], {
    cwd: CLI_DIR,
    timeout: 170_000,
  });
  return { ...JSON.parse(res.stdout), stderr: res.stderr };
}

type Parsed = {
  // A set commander refused has only stderr and exitCode; every test reads those through toMatchObject.
  command: string;
  args: Record<string, unknown>;
  stderr: string;
  exitCode?: number;
};

// Same async spawn and timeout as parse(), for the same SW-567 reasons; one line of JSON per set.
async function parseBatch(sets: string[][]): Promise<Parsed[]> {
  const res = await run(process.execPath, [MAIN, "__parse", "--batch", JSON.stringify(sets)], {
    cwd: CLI_DIR,
    timeout: 170_000,
  });
  const lines = res.stdout.trim().split("\n");
  if (lines.length !== sets.length)
    throw new Error(`${sets.length} sets, ${lines.length} lines:\n${res.stdout}\n${res.stderr}`);
  return lines.map((l) => JSON.parse(l));
}

const SHARED_INIT_ARGV = [
  "--work-type",
  "refactor",
  "--context-strategy",
  "icm",
  "--harness",
  "mcp",
  "--autonomous",
  "--model",
  "mid",
  "--auto-stop",
  "--test-path",
  "/t",
  "--description",
  "d",
  "--starting-prompt",
  "p",
];

// [old argv, new argv]; the same argv twice is a spelling SW-186 kept, which must not warn.
const CASES: [string[], string[]][] = [
  [
    ["up", "f", "--dev", "-w", "/ws"],
    ["feature", "up", "f", "--dev", "-w", "/ws"],
  ],
  [
    ["down", "f", "-v", "--all-features"],
    ["feature", "down", "f", "-v", "--all-features"],
  ],
  [
    ["restart", "f"],
    ["feature", "restart", "f"],
  ],
  [
    ["pause", "f"],
    ["feature", "pause", "f"],
  ],
  [
    ["resume", "f"],
    ["feature", "resume", "f"],
  ],
  [
    ["stop", "f"],
    ["feature", "stop", "f"],
  ],
  [
    ["stop", "f", "--via-daemon"],
    ["feature", "stop", "f", "--via-daemon"],
  ],
  [
    ["stop", "--if-idle", "--via-daemon"],
    ["internal", "session-end", "--via-daemon"],
  ],
  [
    ["stop", "f", "--idle", "30"],
    ["internal", "reap", "30", "f"],
  ],
  [
    ["status", "-v", "--intercepts", "--json"],
    ["feature", "status", "-v", "--intercepts", "--json"],
  ],
  [
    ["status", "--k8s"],
    ["infra", "status"],
  ],
  [
    ["services", "f"],
    ["feature", "services", "f"],
  ],
  [
    ["logs", "f", "api"],
    ["feature", "logs", "f", "api"],
  ],
  [
    ["remove", "f", "api"],
    ["feature", "drop", "f", "api"],
  ],
  [
    ["test", "f", "--scaffold", "--base-url", "https://x"],
    ["feature", "test", "f", "--scaffold", "--base-url", "https://x"],
  ],
  [
    ["open", "f", "--path", "/p"],
    ["feature", "open", "f", "--path", "/p"],
  ],
  [
    ["intercept", "f", "-s", "api", "--leave"],
    ["infra", "intercept", "f", "-s", "api", "--leave"],
  ],
  [
    ["connect", "--k8s"],
    ["infra", "connect", "--k8s"],
  ],
  [["proxy-reload"], ["infra", "proxy-reload"]],
  [
    ["workspace", "new", "f", "--issue-id", "SW-1", "-s", "api,web", "--autonomous"],
    ["workspace", "new", "f", "--issue-id", "SW-1", "-s", "api,web", "--autonomous"],
  ],
  [
    ["init-workspace", "--feature", "f", "--refresh-issue"],
    ["workspace", "init", "--feature", "f", "--refresh-issue"],
  ],
  // SW-1195: the init options both commands share reach the namespace with their values.
  [
    ["workspace", "new", "f", ...SHARED_INIT_ARGV],
    ["workspace", "new", "f", ...SHARED_INIT_ARGV],
  ],
  [
    ["init-workspace", ...SHARED_INIT_ARGV],
    ["workspace", "init", ...SHARED_INIT_ARGV],
  ],
  [["list-workspaces"], ["workspace", "list"]],
  [
    ["workflow", "export", "ws", "--to", "/d"],
    ["workflow", "export", "ws", "--to", "/d"],
  ],
  [
    ["close-out", "n", "-y"],
    ["workspace", "close", "n", "-y"],
  ],
  [
    ["close-out", "n", "--abandon", "why"],
    ["workspace", "abandon", "why", "n"],
  ],
  [
    ["remove-workspace", "n", "--abandon", "why"],
    ["workspace", "abandon", "why", "n"],
  ],
  [
    ["code", "f"],
    ["workspace", "code", "f"],
  ],
  [
    ["starting-prompt", "--start", "/d"],
    ["workspace", "prompt", "--start", "/d"],
  ],
  [
    ["start-args", "--start", "/d"],
    ["workspace", "prompt", "--args", "--start", "/d"],
  ],
  [
    ["pr", "open", "sandbox", "--no-wait"],
    ["pr", "open", "sandbox", "--no-wait"],
  ],
  [
    ["pr", "adopt", "12", "sandbox"],
    ["pr", "adopt", "12", "sandbox"],
  ],
  [
    ["pr", "adopt", "--no-pr", "on base", "sandbox"],
    ["pr", "adopt", "--no-pr", "on base", "sandbox"],
  ],
  [
    ["pr", "watch", "--install"],
    ["pr", "watch", "--install"],
  ],
  [
    ["pr", "new", "sandbox", "--slug", "s"],
    ["pr", "new", "sandbox", "--slug", "s"],
  ],
  [
    ["pr", "rebase", "sandbox", "--autosquash"],
    ["pr", "rebase", "sandbox", "--autosquash"],
  ],
  [
    ["issue", "view", "SW-1", "--json"],
    ["issue", "view", "SW-1", "--json"],
  ],
  [
    ["issue", "update", "--status", "Done", "--comment", "c"],
    ["issue", "update", "--status", "Done", "--comment", "c"],
  ],
  [
    ["issue", "create", "--project", "SW", "--type", "bug", "--title", "t"],
    ["issue", "create", "--project", "SW", "--type", "bug", "--title", "t"],
  ],
  [
    ["issue", "assign", "SW-1", "o/app#2", "--to", "me"],
    ["issue", "assign", "SW-1", "o/app#2", "--to", "me"],
  ],
  [
    [
      "issue",
      "create",
      "--project",
      "SW",
      "--title",
      "t",
      "--relates",
      "SW-1",
      "--relates",
      "SW-2",
    ],
    [
      "issue",
      "create",
      "--project",
      "SW",
      "--title",
      "t",
      "--relates",
      "SW-1",
      "--relates",
      "SW-2",
    ],
  ],
  [
    ["skills", "check"],
    ["skills", "check"],
  ],
  [
    ["standards", "check"],
    ["standards", "check"],
  ],
  [
    ["standards", "check", "--tree", "/t"],
    ["standards", "check", "--tree", "/t"],
  ],
  [
    ["standards", "match", "a.ts", "--tree", "/t"],
    ["standards", "match", "a.ts", "--tree", "/t"],
  ],
  [
    ["notes", "graduate", "3", "--kind", "rule"],
    ["notes", "graduate", "3", "--kind", "rule"],
  ],
  [
    ["hooks", "gate"],
    ["internal", "gate"],
  ],
  [
    ["hooks", "pr-guard"],
    ["internal", "pr-guard"],
  ],
  [
    ["hooks", "agent-state"],
    ["internal", "agent-state"],
  ],
  [["wait-load"], ["internal", "wait-load"]],
  [
    ["setup", "--check"],
    ["machine", "setup", "--check"],
  ],
  [
    ["config", "--check"],
    ["machine", "config", "--check"],
  ],
  [
    ["detect", "r", "--dry-run", "--no-assist"],
    ["machine", "detect", "r", "--dry-run", "--no-assist"],
  ],
  [
    ["migrate", "--check", "--workspaces"],
    ["machine", "migrate", "--check", "--workspaces"],
  ],
  [
    ["clean", "--dry-run"],
    ["machine", "clean", "--dry-run"],
  ],
  [
    ["machine", "tokens", "--remove"],
    ["machine", "tokens", "--remove"],
  ],
  [
    ["machine", "ingest-login", "--broker-url", "https://b.example/", "--client-id", "Iv1.x"],
    ["machine", "ingest-login", "--broker-url", "https://b.example/", "--client-id", "Iv1.x"],
  ],
  [
    ["stats", "--collect", "5"],
    ["machine", "stats", "--collect", "5"],
  ],
  [
    ["optimize", "-i", "3"],
    ["machine", "optimize", "-i", "3"],
  ],
  [
    ["cache", "prune", "pnpm", "--dry-run"],
    ["cache", "prune", "pnpm", "--dry-run"],
  ],
  [
    ["registry", "--check"],
    ["registry", "--check"],
  ],
  [
    ["up", "infra"],
    ["infra", "up"],
  ],
  [
    ["down", "infra", "-v"],
    ["infra", "down", "-v"],
  ],
  [
    ["restart", "infra"],
    ["infra", "restart"],
  ],
  [
    ["stop", "infra"],
    ["infra", "stop"],
  ],
  [
    ["metrics", "rebuild"],
    ["metrics", "rebuild"],
  ],
  [
    ["budget", "starts", "add", "sw-1", "sw-2", "--cap", "0"],
    ["budget", "starts", "add", "sw-1", "sw-2", "--cap", "0"],
  ],
];

// Started by the first case, never at module load, so a failed spawn fails inside a test.
let table: Promise<Parsed[]> | undefined;
const tableResults = () => (table ??= parseBatch(CASES.flat()));

describe("command spellings", () => {
  // %j formats only the first argument, so the titles (and snapshot keys) are unchanged.
  it.each(CASES.map(([o, n], i) => [o, n, i] as const))("%j", async (oldArgv, newArgv, i) => {
    const results = await tableResults();
    const [before, after] = [results[2 * i], results[2 * i + 1]];
    expect(before.args).toMatchSnapshot();
    expect(after.args).toMatchObject(before.args);
    expect(after.stderr).toBe("");
    if (newArgv.join(" ") === oldArgv.join(" ")) return;
    // One stderr line naming the removal release and the new noun and verb; stdout stays the JSON above.
    expect(before.stderr.trim().split("\n")).toHaveLength(1);
    expect(before.stderr).toMatch(
      new RegExp(
        `removed in \\d+\\.\\d+\\.\\d+; use 'werkmeister ${newArgv[0] === "ws" ? "workspace" : newArgv[0]} ${newArgv[1]}`,
      ),
    );
  });

  it("a batch carries no state from one set to the next, and an error ends only its own set", async () => {
    const issue = ["issue", "create", "--project", "SW", "--title", "t"];
    const [linked, unlinked, noBuild, build, refused, after] = await parseBatch([
      [...issue, "--relates", "SW-1"],
      issue,
      ["workspace", "init", "--no-build"],
      ["workspace", "init"],
      ["workspace", "status"],
      ["feature", "up", "f"],
    ]);
    expect(linked.args.relates).toEqual(["SW-1"]);
    expect(unlinked.args.relates).toEqual([]);
    expect(noBuild.args.build).toBe(false);
    expect(build.args.build).toBe(true);
    expect(refused).toMatchObject({
      exitCode: 1,
      stderr: expect.stringContaining("unknown command 'status'"),
    });
    expect(after).toMatchObject({ command: "feature up", stderr: "" });
  });

  // SW-1314: a lost flag would run a real connect, which can recreate the shared containers.
  it("infra connect --dry-run parses to dryRun: true, and --k8s can't join it", async () => {
    const [dry, both] = await parseBatch([
      ["infra", "connect", "--dry-run"],
      ["infra", "connect", "--dry-run", "--k8s"],
    ]);
    expect(dry.args).toEqual({ k8s: false, dryRun: true });
    expect(both).toMatchObject({
      exitCode: expect.any(Number),
      stderr: expect.stringContaining("'--dry-run' cannot be used with option '--k8s'"),
    });
    expect(both.exitCode).not.toBe(0);
  });

  // SW-445: the `workspace <feature>` default outlived its 0.58.0 removal and made any
  // mistyped verb (`workspace status`) create a workspace.
  it.each([["workspace"], ["ws"]])("%s <unknown word> fails and creates nothing", async (noun) => {
    await expect(parse([noun, "status"])).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("unknown command 'status'"),
    });
  });

  // SW-216: the flag must survive main.ts's namespace whitelist, or init always builds.
  it("workspace init --no-build parses to build: false; the default stays true", async () => {
    expect((await parse(["workspace", "init", "--no-build"])).args.build).toBe(false);
    expect((await parse(["workspace", "init"])).args.build).toBe(true);
  });

  // SW-1469: --work-type takes any lowercase-hyphen name (a repo or user workflow type), as the form does.
  it.each([[["workspace", "new", "x"]], [["workspace", "init"]]])(
    "%j: --work-type takes a non-built-in type and refuses a bad name (SW-1469)",
    async (cmd) => {
      const [ok, bad] = await parseBatch([
        [...cmd, "--work-type", "review"],
        [...cmd, "--work-type", "Not_A_Type"],
      ]);
      expect(ok).toMatchObject({ args: { work_type: "review" }, stderr: "" });
      expect(bad).toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining("--work-type"),
      });
    },
  );

  // SW-404: the global --log-level parses before or after the command, and -v keeps its per-command meaning.
  it("--log-level is a global option; feature status -v still means verbose", async () => {
    const [before, afterCmd] = await parseBatch([
      ["--log-level", "info", "feature", "status", "-v"],
      ["feature", "status", "-v", "--log-level", "debug"],
    ]);
    for (const p of [before, afterCmd]) {
      expect(p.exitCode).toBeUndefined();
      expect(p.command).toBe("feature status");
      expect(p.args.verbose).toBe(true);
    }
  });

  it("workspace new and init --group reach run() (SW-459)", async () => {
    const [created, inited] = await Promise.all([
      parse(["workspace", "new", "f", "--group", "SW-2,SW-3"]),
      parse(["workspace", "init", "--group", "SW-2,SW-3"]),
    ]);
    expect(created.args.group).toBe("SW-2,SW-3");
    expect(inited.args.group).toBe("SW-2,SW-3");
  });
});
