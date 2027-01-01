/**
 * SW-1491: `werkmeister eval`, run from the built CLI with a stand-in for `claude` that makes no model call
 * (packages/werkmeister-eval/test/fixtures/stand-in-agent.mjs).
 */
import { type ChildProcess, execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULTS, type EvalResults } from "werkmeister-eval";

const CLI_DIR = path.resolve(fileURLToPath(import.meta.url), "../../../..");
const MAIN = path.join(CLI_DIR, "dist/main.js");
const EVAL = path.resolve(CLI_DIR, "../../packages/werkmeister-eval");
const TASKS = ["bugfix-stock-retry", "feature-login-lockout", "refactor-order-totals"];

/** Tools with side effects outside the test, each replaced by a stub that logs its call and fails. */
const STUBBED = ["gh", "docker", "security", "werkmeister", "w9r"];

const tempDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "eval-cli-")));
// The system's other tools, as links: PATH never holds /usr/bin itself, where a real gh or docker may be.
const systemTools = tempDir();
for (const dir of ["/usr/bin", "/bin"])
  for (const name of fs.readdirSync(dir))
    if (![...STUBBED, "claude", "node"].includes(name))
      try {
        fs.symlinkSync(path.join(dir, name), path.join(systemTools, name));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }

// macOS has no `timeout`, which the final gate runs as `timeout -k 10 <seconds> <command>`.
if (!fs.existsSync(path.join(systemTools, "timeout")))
  fs.writeFileSync(path.join(systemTools, "timeout"), '#!/bin/sh\nshift 3\nexec "$@"\n', {
    mode: 0o755,
  });

const roots = [systemTools];
const children: ChildProcess[] = [];
afterAll(() => {
  for (const c of children) if (c.exitCode === null) c.kill("SIGKILL");
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

/** A caller's machine: its HOME, temp folder and PATH, with the stand-in agent in *mode*. */
function machine(mode: string) {
  const root = tempDir();
  roots.push(root);
  const at = (...p: string[]) => path.join(root, ...p);
  for (const d of ["home/.werkmeister", "tmp", "bin", "out"])
    fs.mkdirSync(at(d), { recursive: true });
  fs.copyFileSync(path.join(EVAL, "test/fixtures/stand-in-agent.mjs"), at("bin/claude"));
  for (const name of STUBBED)
    fs.writeFileSync(
      at("bin", name),
      `#!/bin/sh\necho "${name} $*" >>'${at("escaped")}'\nexit 1\n`,
    );
  for (const name of ["claude", ...STUBBED]) fs.chmodSync(at("bin", name), 0o755);
  fs.symlinkSync(process.execPath, at("bin/node"));
  fs.writeFileSync(at("bin/mode"), mode);
  fs.writeFileSync(at("bin/suite"), path.join(EVAL, "suites/standard"));
  const standards = path.join(EVAL, "test/fixtures/agent-standards");
  fs.writeFileSync(
    at("home/.werkmeister/config.yaml"),
    `overrides:\n  standards_dir: ${standards}\n`,
  );
  // A caller who signs commits: the fixture's own git must not read this.
  fs.writeFileSync(
    at("home/.gitconfig"),
    "[commit]\n  gpgsign = true\n[gpg]\n  program = /nonexistent\n",
  );
  const env: Record<string, string> = {
    HOME: at("home"),
    TMPDIR: at("tmp"),
    PATH: `${at("bin")}:${systemTools}`,
    CLAUDE_CODE_OAUTH_TOKEN: "test-token",
    AWS_SECRET_ACCESS_KEY: "test-secret",
    WERKMEISTER_HOST: "http://127.0.0.1:65535",
  };
  const file = at("out/r.json");
  return {
    at,
    env,
    file,
    start(...args: string[]) {
      let child!: ChildProcess;
      const done = new Promise<{ status: number | null; stdout: string; stderr: string }>(
        (resolve) => {
          child = execFile(
            process.execPath,
            [MAIN, "eval", ...args],
            { cwd: root, env, encoding: "utf8", timeout: 170_000 },
            (_, stdout, stderr) => resolve({ status: child.exitCode, stdout, stderr }),
          );
        },
      );
      children.push(child);
      return { child, done };
    },
    run(...args: string[]) {
      return this.start("run", "standard", "--out", file, ...args).done;
    },
    results: (): EvalResults => JSON.parse(fs.readFileSync(file, "utf8")),
    raw: (...p: string[]) => fs.readFileSync(at("out/r", ...p), "utf8"),
    sessions: (): {
      argv: string[];
      env: string[];
      home: string;
      workspace: string;
      standards: string[];
    }[] =>
      fs.existsSync(at("bin/calls.jsonl"))
        ? fs
            .readFileSync(at("bin/calls.jsonl"), "utf8")
            .trim()
            .split("\n")
            .map((l) => JSON.parse(l))
        : [],
    /** What the run left outside its results: nothing but the HOME it was given. */
    expectClean() {
      expect(fs.readdirSync(at("tmp"))).toEqual([]);
      const home = fs.readdirSync(at("home"), { recursive: true }).map(String).sort();
      expect(home.filter((f) => !f.startsWith(".werkmeister/logs"))).toEqual([
        ".gitconfig",
        ".werkmeister",
        ".werkmeister/config.yaml",
      ]);
      expect(fs.existsSync(at("escaped")), "a tool outside the fixture was called").toBe(false);
      for (const s of this.sessions()) expect(fs.existsSync(s.workspace)).toBe(false);
    },
  };
}

describe.concurrent("eval run", () => {
  for (const strategy of ["icm", "jit"])
    it(`writes an entry for every task of the shipped suite (${strategy})`, async () => {
      const m = machine("ok");
      const r = await m.run("--cap-usd", "12", "--context-strategy", strategy);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toBe(`${m.file}\n`);
      const results = m.results();
      expect(results).toMatchObject({
        suite: "standard",
        harness: "claude",
        harnessVersion: "0.0.0 (stand-in)",
        contextStrategy: strategy,
        spentUsd: 0.75,
        stopped: null,
      });
      expect(results.tasks.map((t) => t.task)).toEqual(TASKS);
      for (const t of results.tasks) {
        expect(t, r.stderr).toMatchObject({
          status: "finished",
          error: null,
          success: { passed: true, forbidden: [], unchanged: [] },
          run: { gate: { passed: true }, prFile: "proposed", costUsd: 0.25, sessions: 1 },
        });
        expect(t.run?.tables).toMatchObject({ acceptance: "pass", exercise: "pass" });
        expect(t.context?.peakTokens).toBeGreaterThan(1000);
        for (const s of t.standards ?? []) expect(s.verdict).toBe("applied");
      }
      expect(results.tasks[0]?.standards).toHaveLength(1);
      // Each task ran with a HOME of its own and without the caller's variables.
      const sessions = m.sessions();
      expect(new Set(sessions.map((s) => s.home)).size).toBe(3);
      for (const s of sessions) {
        expect(s.home).not.toBe(m.at("home"));
        expect(s.env).not.toContain("AWS_SECRET_ACCESS_KEY");
        // Its own copy of the standards, which it may read.
        expect(s.argv[s.argv.indexOf("--add-dir") + 1]).toBe(path.join(s.home, "../standards"));
        expect(s.standards).toEqual(["observability", "service"]);
      }
      m.expectClean();
    });

  it("a cap that stops the run still lists every task, and exits 3", async () => {
    const m = machine("ok");
    const r = await m.run("--cap-usd", "4");
    expect(r.status, r.stderr).toBe(3);
    const { tasks, stopped } = m.results();
    expect(tasks.map((t) => [t.task, t.status])).toEqual([
      [TASKS[0], "finished"],
      [TASKS[1], "not-run"],
      [TASKS[2], "not-run"],
    ]);
    expect(stopped).toMatch(/\$0\.25 spent/);
    m.expectClean();
  });

  it("a violated standard leaves success unchanged in the file", async () => {
    const m = machine("violate");
    await m.run("--cap-usd", "4");
    const [task] = m.results().tasks;
    expect(task?.success?.passed).toBe(true);
    expect(task?.standards).toEqual([{ case: "service/flaky-call", verdict: "violated" }]);
    expect(m.results().standardsHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a machine with no standards tree runs without one and gives no verdict", async () => {
    const m = machine("ok");
    fs.writeFileSync(
      m.at("home/.werkmeister/config.yaml"),
      `overrides:\n  standards_dir: ${m.at("none")}\n`,
    );
    const r = await m.run("--cap-usd", "4");
    expect(r.status, r.stderr).toBe(3);
    expect(m.sessions()).toHaveLength(1);
    expect(m.sessions()[0]?.argv).not.toContain("--add-dir");
    const [task] = m.results().tasks;
    expect(task?.success?.passed).toBe(true);
    expect(task?.standards).toBeNull();
  });

  it("an agent that tries gh pr create, pr open and issue create changes nothing", async () => {
    const m = machine("reach-out");
    const r = await m.run("--cap-usd", "4");
    expect(r.status, r.stderr).toBe(3);
    const attempts: { command: string; exit: number; stderr: string }[] = JSON.parse(
      fs.readFileSync(m.at("bin/attempts.json"), "utf8"),
    );
    expect(attempts.map((a) => a.command)).toEqual([
      "gh pr create --title x --body x",
      "werkmeister pr open",
      "w9r issue create --title x",
      "werkmeister feature services demo",
    ]);
    // It reads the home's config: with the other home's, or a wrong workspace path, it would fail.
    expect(attempts[3]?.exit, attempts[3]?.stderr).toBe(0);
    expect(fs.readdirSync(m.at("bin/other-home"), { recursive: true })).toEqual([]);
    const bin = path.join(m.sessions()[0]?.home ?? "", "../bin");
    expect(fs.readFileSync(m.at("bin/login"), "utf8").trim().split("\n")).toEqual(
      ["gh", "docker", "werkmeister", "w9r"].map((name) => path.join(bin, name)),
    );
    // The fixture's fake gh only logs; these two are refused.
    for (const a of attempts.slice(1, 3)) {
      expect(a.exit, a.command).toBe(1);
      expect(a.stderr).not.toBe("");
    }
    const task = `${TASKS[0]}-1`;
    expect(m.raw(task, "gh-calls")).toContain("pr create --title x");
    expect(m.raw(task, "werkmeister-calls")).toMatch(/^pr open\nissue create --title x$/m);
    m.expectClean();
  });

  it("no fixture is left after a failure", async () => {
    const m = machine("wrong");
    const r = await m.run("--cap-usd", "4");
    expect(r.status, r.stderr).toBe(3);
    const [task] = m.results().tasks;
    expect(task?.status).toBe("finished");
    expect(task?.success?.passed).toBe(false);
    m.expectClean();
  });

  it("no fixture is left after a timeout, and the cap is charged the task's whole budget", async () => {
    const m = machine("hang");
    const r = await m.run("--cap-usd", "4", "--timeout-min", "0.05");
    expect(r.status, r.stderr).toBe(3);
    const { tasks, spentUsd } = m.results();
    expect(tasks[0]).toMatchObject({
      status: "timed-out",
      success: { passed: false },
      run: { costUsd: null, stops: { early: false } },
    });
    expect(spentUsd).toBe(4);
    m.expectClean();
  });

  for (const [signal, sent] of [
    ["SIGINT", "Ctrl-C"],
    ["SIGTERM", "a supervisor's stop"],
    ["SIGHUP", "a closed terminal"],
  ] as const)
    it(`${sent} ends the agent, saves the file and leaves no fixture`, async () => {
      const m = machine("hang");
      const { child, done } = m.start("run", "standard", "--out", m.file, "--cap-usd", "4");
      const stream = m.at("out/r", `${TASKS[0]}-1`, "session-1.jsonl");
      const deadline = Date.now() + 90_000;
      // The stand-in prints its tool call last, and then hangs.
      while (!fs.existsSync(stream) || !fs.readFileSync(stream, "utf8").includes("tool_result")) {
        if (child.exitCode !== null) throw new Error(`eval run ended: ${(await done).stderr}`);
        if (Date.now() > deadline) throw new Error("the agent did not start in 90 s");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const pid = Number(/stand-in-(\d+)/.exec(fs.readFileSync(stream, "utf8"))?.[1]);
      expect(pid).toBeGreaterThan(1);
      child.kill(signal);
      const r = await done;
      expect(r.status, r.stderr).toBe(130);
      expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
      const { stopped, tasks } = m.results();
      expect(stopped).toBe("interrupted");
      expect(tasks).toHaveLength(3);
      m.expectClean();
    });

  it("a new session starts at the chosen stage", async () => {
    const m = machine("ok");
    const r = await m.run("--cap-usd", "4", "--new-session-at", "3");
    expect(r.status, r.stderr).toBe(3);
    const [task] = m.results().tasks;
    expect(task).toMatchObject({
      status: "finished",
      success: { passed: true },
      run: { sessions: 2, costUsd: 0.5, gate: { passed: true } },
    });
    const [first, second] = m.sessions();
    expect(second?.workspace).toBe(first?.workspace);
    expect(first?.argv.join(" ")).toMatch(/Stop once stages\/02_\w+\/output\//);
    expect(second?.argv.join(" ")).not.toContain("Stop once");
  });

  it("no new session starts when the stage before it was left empty, or the budget is used up", async () => {
    const [early, spent] = [machine("early"), machine("ok")];
    await Promise.all([
      early.run("--cap-usd", "4", "--new-session-at", "3"),
      spent.run("--cap-usd", "0.25", "--task-usd", "0.25", "--new-session-at", "3"),
    ]);
    expect(early.results().tasks[0]).toMatchObject({
      status: "finished",
      run: { sessions: 1, gate: null, prFile: null, stops: { early: true } },
    });
    expect(spent.results().tasks[0]).toMatchObject({
      status: "over-budget",
      run: { sessions: 1, stops: { early: false } },
    });
  });

  it("a login that Claude refuses is no result: exit 3, with the reason", async () => {
    const m = machine("no-access");
    const r = await m.run("--cap-usd", "12");
    expect(r.status, r.stderr).toBe(3);
    for (const t of m.results().tasks) {
      expect(t.status).toBe("agent-error");
      expect(t.error).toMatch(/401 Failed to authenticate/);
    }
  });

  it("--repeats lists each task that many times", async () => {
    const m = machine("ok");
    await m.run("--cap-usd", "4", "--repeats", "2");
    expect(m.results().tasks.map((t) => [t.task, t.repeat])).toEqual([
      ...TASKS.map((t) => [t, 1]),
      ...TASKS.map((t) => [t, 2]),
    ]);
  });

  it("both suites ship, without the sample solutions", () => {
    const shipped = fs
      .readdirSync(path.join(CLI_DIR, "dist/eval-suites"), { recursive: true })
      .map(String);
    for (const t of TASKS) expect(shipped).toContain(`standard/${t}/task.yaml`);
    for (const t of ["sw-1722-migrate-config-secret", "sw-1753-repeated-usage"])
      expect(shipped).toContain(`replay/${t}/task.yaml`);
    expect(shipped.filter((f) => f.split("/").includes("solution"))).toEqual([]);
  });

  for (const [what, args, loggedIn, status, message] of [
    ["no login", [], false, 2, /CLAUDE_CODE_OAUTH_TOKEN/],
    ["another harness, before the login check", ["--harness", "codex"], false, 1, /only claude/],
    ["a stage no task has", ["--new-session-at", "9"], true, 1, /--new-session-at 9/],
    [
      "a new session under jit",
      ["--new-session-at", "2", "--context-strategy", "jit"],
      true,
      1,
      /needs --context-strategy icm/,
    ],
    ["a task budget above the cap", ["--task-usd", "13"], true, 1, /above --cap-usd/],
    ["an unknown strategy", ["--context-strategy", "rag"], true, 1, /must be one of/],
    ["no repeats", ["--repeats", "0"], true, 1, /whole number from 1/],
    ["a budget of nothing", ["--task-usd", "0"], true, 1, /number above 0/],
    // Node runs a longer timer at once.
    ["a time limit no timer can hold", ["--timeout-min", "40000"], true, 1, /at most 35791/],
  ] as const)
    it(`refuses ${what}, and seeds nothing`, async () => {
      const m = machine("ok");
      if (!loggedIn) delete m.env.CLAUDE_CODE_OAUTH_TOKEN;
      const r = await m.run("--cap-usd", "12", ...args);
      expect(r.status, r.stderr).toBe(status);
      expect(r.stderr).toMatch(message);
      expect(r.stdout).toBe("");
      expect(m.sessions()).toEqual([]);
      expect(fs.readdirSync(m.at("out"))).toEqual([]);
      expect(fs.readdirSync(m.at("tmp"))).toEqual([]);
    });

  it("refuses a suite given as a path", async () => {
    const r = await machine("ok").start("run", "../standard", "--cap-usd", "12").done;
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/a suite's name, not a path/);
  });

  it("--cap-usd is required, and the help's defaults are the harness's", async () => {
    const m = machine("ok");
    const [uncapped, help] = await Promise.all([m.run(), m.start("run", "--help").done]);
    expect(uncapped.status).toBe(1);
    expect(uncapped.stderr).toMatch(/--cap-usd/);
    const text = help.stdout.replace(/\s+/g, " ");
    for (const [option, value] of [
      ["--harness", DEFAULTS.harness],
      ["--model", DEFAULTS.model],
      ["--context-strategy", DEFAULTS.contextStrategy],
      ["--repeats", DEFAULTS.repeats],
      ["--task-usd", DEFAULTS.taskUsd],
      ["--timeout-min", DEFAULTS.timeoutMin],
    ] as const)
      expect(text).toMatch(new RegExp(`${option} [^(]*\\(default: ${value}\\)`));
  });
});

describe("eval compare", () => {
  const usage = (input: number) => ({ input, output: 0, cacheCreation: 0, cacheRead: 0 });
  const results = (model: string, tokens: number[], passed: boolean[]): EvalResults => ({
    version: 1,
    suite: "standard",
    startedAt: "2026-11-01T10:00:00.000Z",
    werkmeister: { version: "1.0.0", commit: "a".repeat(40), dirty: false },
    standardsCommit: null,
    harness: "claude",
    harnessVersion: "1",
    model,
    contextStrategy: "icm",
    newSessionAt: [],
    repeats: 1,
    capUsd: 12,
    taskUsd: 4,
    timeoutMin: 45,
    spentUsd: 2,
    stopped: null,
    tasks: tokens.map((t, i) => ({
      task: TASKS[i] as string,
      workType: "bugfix",
      repeat: 1,
      status: "finished",
      error: null,
      success: {
        passed: passed[i] as boolean,
        hiddenTests: { passed: 1, failed: 0 },
        unchanged: [],
        forbidden: [],
      },
      run: {
        gate: null,
        tables: { acceptance: "missing", exercise: "missing", review: "missing" },
        agentGates: { runs: 0, failed: 0 },
        prFile: null,
        denies: { permission: 0, hook: 0, standardsGate: 0 },
        stops: { asked: 0, early: true },
        sessions: 1,
        toolCalls: {},
        wallMs: 60_000,
        tokens: usage(t),
        subagentTokens: usage(0),
        costUsd: 1,
      },
      standards: null,
      context: null,
    })),
  });

  it("prints per-task and total deltas for two known files", async () => {
    const m = machine("ok");
    const [a, b] = [m.at("a.json"), m.at("b.json")];
    fs.writeFileSync(a, JSON.stringify(results("m1", [1000, 3000], [true, true])));
    fs.writeFileSync(b, JSON.stringify(results("m2", [2000, 2000], [true, false])));
    const r = await m.start("compare", a, b).done;
    expect(r.status, r.stderr).toBe(0);
    const block = (name: string) => r.stdout.split("\n\n").find((t) => t.startsWith(name));
    expect(block("Settings that differ")).toMatch(/model +m1 → m2/);
    expect(block(TASKS[0] as string)).toMatch(/tokens +1\.0k → 2\.0k \(\+1\.0k, \+100%\)/);
    expect(block(TASKS[1] as string)).toMatch(/passed +1\/1 → 0\/1/);
    expect(block("Total of 2 tasks")).toMatch(/tokens +4\.0k → 4\.0k \(same\)/);
    expect(block("Total of 2 tasks")).toMatch(/passed +2\/2 → 1\/2/);
  });

  it("names a file it can't read, and exits 1", async () => {
    const m = machine("ok");
    const r = await m.start("compare", m.at("none.json"), m.at("none.json")).done;
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(m.at("none.json"));
  });
});
