/**
 * `sandbox detect` end to end through runDetect with injected tools, so
 * nothing shells out to git or helm and nothing talks to a real harness.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Answer, Resolver } from "werkmeister-core/fragment_detect";
import type { Runner } from "werkmeister-core/machine_setup";
import { type LogEvent, withReporter } from "werkmeister-core/reporter";

let validationErrors: string[] | null = null;
vi.mock("werkmeister-core/fragment_detect", async (orig) => {
  const actual = await orig<typeof import("werkmeister-core/fragment_detect")>();
  return {
    ...actual,
    validateFragment: (...a: Parameters<typeof actual.validateFragment>) =>
      validationErrors ?? actual.validateFragment(...a),
  };
});

import { type DetectDeps, run, runDetect } from "../../commands/detect.js";

const noTools: Runner = (cmd) =>
  cmd[0] === "git" ? [128, "fatal: not a git repository"] : [127, `${cmd[0]}: command not found`];

function repo(files: Record<string, string>): { root: string; reposRoot: string } {
  const reposRoot = fs.mkdtempSync(path.join(os.tmpdir(), "detect-cmd-"));
  const root = path.join(reposRoot, "shop");
  for (const [rel, body] of Object.entries(files)) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }
  return { root, reposRoot };
}

const NODE_APP = {
  "package.json": JSON.stringify({
    name: "shop",
    scripts: { dev: "node server.js", test: "node --test" },
    dependencies: { express: "4" },
  }),
  Dockerfile: 'FROM node:22-alpine\nEXPOSE 8080\nCMD ["node", "server.js"]\n',
};
const GO_APP = { "services/api/Dockerfile": 'FROM golang:1.23\nEXPOSE 9000\nCMD ["/app/api"]\n' };

function deps(reposRoot: string, over: Partial<DetectDeps> = {}): DetectDeps {
  return {
    runner: noTools,
    resolver: async () => [],
    assistant: "Claude",
    interactive: false,
    reposRoot,
    localPath: path.join(reposRoot, "no-local.yaml"),
    portsPerSlot: 20,
    standards: [],
    cwd: reposRoot,
    ...over,
  };
}
const args = (
  over: Partial<{
    repo: string | null;
    dryRun: boolean;
    yes: boolean;
    assist: boolean | undefined;
  }> = {},
) => ({
  repo: "shop",
  dryRun: false,
  yes: false,
  assist: undefined,
  ...over,
});

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("sandbox detect", () => {
  it("--dry-run reports and writes nothing", async () => {
    const { root, reposRoot } = repo(NODE_APP);
    expect(await runDetect(args({ dryRun: true }), deps(reposRoot))).toBe(0);
    expect(fs.existsSync(path.join(root, ".werkmeister/services.yaml"))).toBe(false);
  });

  it("without a TTY and without --yes it writes nothing", async () => {
    const { root, reposRoot } = repo(NODE_APP);
    expect(await runDetect(args(), deps(reposRoot))).toBe(0);
    expect(fs.existsSync(path.join(root, ".werkmeister/services.yaml"))).toBe(false);
  });

  it("--yes writes a runnable fragment, and a second run is a no-op", async () => {
    const { root, reposRoot } = repo(NODE_APP);
    expect(await runDetect(args({ yes: true }), deps(reposRoot))).toBe(0);
    const file = path.join(root, ".werkmeister/services.yaml");
    const first = fs.readFileSync(file, "utf8");
    expect(first).toContain("internal_port: 8080");
    expect(first).toContain("command: exec npm run dev");
    expect(first).toContain("shop-install:");
    expect(await runDetect(args({ yes: true }), deps(reposRoot))).toBe(0);
    expect(fs.readFileSync(file, "utf8")).toBe(first);
  });

  it("proposes the default standards in a new fragment, marked as a guess", async () => {
    const { root, reposRoot } = repo(NODE_APP);
    const withStandards = deps(reposRoot, { standards: ["comments", "engineering"] });
    expect(await runDetect(args({ yes: true }), withStandards)).toBe(0);
    const text = fs.readFileSync(path.join(root, ".werkmeister/services.yaml"), "utf8");
    expect(text).toMatch(
      /^repo:\n {2}standards: # guessed: .+\n {4}- comments\n {4}- engineering$/m,
    );
  });

  it("--assist sends the guesses to the resolver and writes its answers as inferred", async () => {
    const { root, reposRoot } = repo(GO_APP);
    const resolver = vi.fn<Resolver>(async (_root, questions) => {
      expect(questions.map((q) => q.id)).toContain("api.command");
      return [
        {
          item: "api.command",
          value: "cd services/api && exec go run .",
          reason: "README dev section",
          files_read: ["README.md"],
        } satisfies Answer,
      ];
    });
    expect(await runDetect(args({ yes: true, assist: true }), deps(reposRoot, { resolver }))).toBe(
      0,
    );
    expect(resolver).toHaveBeenCalledOnce();
    expect(fs.readFileSync(path.join(root, ".werkmeister/services.yaml"), "utf8")).toContain(
      "command: cd services/api && exec go run . # inferred by --assist: README dev section",
    );
  });

  it("a failing resolver keeps the deterministic guesses and still writes", async () => {
    const { root, reposRoot } = repo(GO_APP);
    const resolver: Resolver = async () => {
      throw new Error("not logged in");
    };
    expect(await runDetect(args({ yes: true, assist: true }), deps(reposRoot, { resolver }))).toBe(
      0,
    );
    expect(fs.readFileSync(path.join(root, ".werkmeister/services.yaml"), "utf8")).toContain(
      "# guessed:",
    );
  });

  /** What `run()` warns on a machine set to *harness*, with the harness's CLI at *bin*. */
  async function runAssist(reposRoot: string, harness: string, bin: string): Promise<string> {
    vi.stubEnv("WERKMEISTER_CONFIG_FILE", path.join(reposRoot, "home", "config.yaml"));
    // Fixture mode takes *_BIN as given, so a missing fake never falls back to a real CLI.
    vi.stubEnv("WERKMEISTER_FIXTURE", "1");
    vi.stubEnv(`${harness.toUpperCase()}_BIN`, bin);
    fs.mkdirSync(path.join(reposRoot, "home"));
    fs.writeFileSync(
      path.join(reposRoot, "home", "config.yaml"),
      `version: 1\nharness: ${harness}\npaths: { repos_root: ${reposRoot} }\n`,
    );
    const events: LogEvent[] = [];
    const reporter = { emit: (e: LogEvent) => void events.push(e), passthrough: false };
    await withReporter(reporter, () =>
      run({ repo: path.join(reposRoot, "shop"), yes: true, assist: true }),
    );
    return events.flatMap((e) => (e.level === "warn" ? [e.msg] : [])).join("\n");
  }
  afterEach(() => vi.unstubAllEnvs());

  it("--assist asks the machine's default harness and writes its answer (SW-1539)", async () => {
    const { root, reposRoot } = repo(GO_APP);
    const answers = [
      { item: "api.command", value: "exec go run .", reason: "README", files_read: ["README.md"] },
    ];
    const bin = path.join(reposRoot, "codex");
    fs.writeFileSync(
      bin,
      `#!${process.execPath}
const a = process.argv;
process.stdin.resume().on("end", () =>
  require("node:fs").writeFileSync(a[a.indexOf("-o") + 1], ${JSON.stringify(JSON.stringify({ result: JSON.stringify({ answers }) }))}));
`,
      { mode: 0o755 },
    );
    expect(await runAssist(reposRoot, "codex", bin)).not.toContain("pass failed");
    expect(fs.readFileSync(path.join(root, ".werkmeister/services.yaml"), "utf8")).toContain(
      "command: exec go run . # inferred by --assist: README",
    );
  });

  it("a missing install names the harness and how to install it, and keeps the guesses", async () => {
    const { root, reposRoot } = repo(GO_APP);
    const warned = await runAssist(reposRoot, "codex", path.join(reposRoot, "no-codex"));
    expect(warned).toContain("Codex pass failed (Could not find the `codex` CLI.");
    expect(warned).toContain("npm install -g @openai/codex");
    expect(warned).toContain("keeping the deterministic guesses");
    expect(warned).not.toContain("Claude");
    expect(fs.readFileSync(path.join(root, ".werkmeister/services.yaml"), "utf8")).toContain(
      "# guessed:",
    );
  });

  it("--dry-run never calls the resolver, even with --assist", async () => {
    const { reposRoot } = repo(GO_APP);
    const resolver = vi.fn<Resolver>(async () => []);
    await runDetect(args({ dryRun: true, assist: true }), deps(reposRoot, { resolver }));
    expect(resolver).not.toHaveBeenCalled();
  });

  it("with no repo argument outside a git repo it exits 2", async () => {
    const { reposRoot } = repo(NODE_APP);
    expect(await runDetect(args({ repo: null }), deps(reposRoot))).toBe(2);
  });

  it("a repo path that doesn't exist, or isn't a directory, exits 2", async () => {
    const { reposRoot } = repo(NODE_APP);
    expect(await runDetect(args({ repo: "nope" }), deps(reposRoot))).toBe(2);
    expect(await runDetect(args({ repo: "shop/Dockerfile" }), deps(reposRoot))).toBe(2);
  });

  it("a repo with nothing to detect exits 1 and writes nothing", async () => {
    const { root, reposRoot } = repo({ "README.md": "hi" });
    expect(await runDetect(args({ yes: true }), deps(reposRoot))).toBe(1);
    expect(fs.existsSync(path.join(root, ".werkmeister"))).toBe(false);
  });

  // SW-928: the validation errors are the reason nothing was written, so they read as errors under it.
  it("a fragment that fails validation prints errors under 'Not written'", async () => {
    const { root, reposRoot } = repo(GO_APP);
    validationErrors = ["services.api.internal_port: must be a number"];
    const events: LogEvent[] = [];
    const reporter = { emit: (e: LogEvent) => void events.push(e), passthrough: false };
    try {
      const code = await withReporter(reporter, () =>
        runDetect(args({ yes: true }), deps(reposRoot)),
      );
      expect(code).toBe(1);
    } finally {
      validationErrors = null;
    }
    const errors = events.flatMap((e) => (e.level === "error" ? [e.msg] : []));
    expect(errors[0]).toContain("Not written");
    expect(errors[1]).toContain("services.api.internal_port: must be a number");
    expect(fs.existsSync(path.join(root, ".werkmeister/services.yaml"))).toBe(false);
  });

  it("the report says when no test command was found (SW-928)", async () => {
    const { reposRoot } = repo(GO_APP);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await runDetect(args({ dryRun: true }), deps(reposRoot));
    expect(log.mock.calls.flat().join("\n")).toContain("services.api.test: no test command found");
  });
});
