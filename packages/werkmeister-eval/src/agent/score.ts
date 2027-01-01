/** Scores the work itself: does it pass the hidden tests, did it touch the right files, does it follow the standard. */
import fs from "node:fs";
import path from "node:path";
import { checkDiff } from "werkmeister-core/eval_diff";
import { callerEnv, type Env, git, runChild } from "./child.js";
import type { SuccessScore } from "./results.js";
import { PREPARE_LIMIT_MS, prepare } from "./start.js";
import type { Task } from "./suite.js";

const TEST_LIMIT_MS = 60_000;

/**
 * The fixture's variables that the scoring keeps: who commits, and what holds code off the real Docker and daemon.
 * The others can name files the agent wrote.
 */
const KEPT = [
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "DOCKER_HOST",
  "WERKMEISTER_FIXTURE",
  "WERKMEISTER_HOST",
  "WERKMEISTER_DAEMON_RETRY_MS",
];

export interface WorkScore {
  success: SuccessScore;
  standards: { case: string; verdict: string }[] | null;
  /** Why `standards` is null. */
  standardsError: string | null;
  diff: string;
  /** What the hidden tests printed. */
  tests: string;
}

/**
 * Counts from the last TAP summary: code under test can print a line that looks like one, but not after the runner's.
 * Each of the *expected* tests that did not report is a failure.
 */
export function testCounts(
  tap: string,
  files: string[],
  expected: number,
): { passed: number; failed: number } {
  const count = (name: string) =>
    Number(
      tap
        .match(new RegExp(`^# ${name} \\d+$`, "gm"))
        ?.at(-1)
        ?.split(" ")
        .at(-1) ?? 0,
    );
  const lines = tap.split("\n");
  // Code that ends the process early leaves one passed "test" with the file's own name.
  const ended = files.filter((f) => lines.some((l) => l.replace(/^ok \d+ - /, "") === f));
  const passed = Math.max(0, count("pass") - ended.length);
  // Both: a test in a source file is counted too, and could make up for a hidden one that failed.
  return { passed, failed: Math.max(count("tests") - count("pass"), expected - passed) };
}

/** Not a pipe or socket, which can't be copied, nor a git folder: `git add` refuses a nested repo with no commit. */
function isWork(file: string): boolean {
  const stat = fs.lstatSync(file);
  return (
    path.basename(file) !== ".git" && (stat.isFile() || stat.isDirectory() || stat.isSymbolicLink())
  );
}

const nulSplit = (out: string): string[] => out.split("\0").filter(Boolean);

/**
 * Prepares the start code in *repo* and returns the ignored paths that made, such as `node_modules`: none for a
 * made-up task. Git is told to leave them out from here on, by a file of its own: the agent's .gitignore may differ.
 */
async function prepareForScore(
  task: Task,
  repo: string,
  env: Env,
  signal?: AbortSignal,
): Promise<string[]> {
  await prepare(task, repo, env, signal);
  const made = nulSplit(
    await git(
      repo,
      env,
      ...["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"],
    ),
  );
  fs.mkdirSync(path.join(repo, ".git/info"), { recursive: true });
  fs.writeFileSync(
    path.join(repo, ".git/info/exclude"),
    made.map((p) => `/${p.replace(/[\\*?[]/g, "\\$&")}\n`).join(""),
  );
  return made.map((p) => p.replace(/\/$/, ""));
}

/** Copies the files in *from* over *repo*, where a link the agent left could lead the copy out of it. */
function copyOver(from: string, repo: string): void {
  const isFolder = (file: string) =>
    fs.lstatSync(file, { throwIfNoEntry: false })?.isDirectory() ?? false;
  // A folder is listed before what it holds.
  for (const rel of fs.readdirSync(from, { recursive: true }) as string[]) {
    const to = path.join(repo, rel);
    if (!isFolder(path.join(from, rel)) || !isFolder(to))
      fs.rmSync(to, { recursive: true, force: true });
  }
  fs.cpSync(from, repo, { recursive: true });
}

/** Runs the hidden tests over the agent's files in *repo*, which a replay builds first. */
async function runHidden(
  task: Task,
  repo: string,
  env: Env,
  signal?: AbortSignal,
): Promise<{ hiddenTests: SuccessScore["hiddenTests"]; tests: string }> {
  let files = task.hiddenTests;
  if (task.replay) {
    const [command, ...args] = task.replay.build;
    const limit = { cwd: repo, env, timeoutMs: PREPARE_LIMIT_MS, signal };
    const ran = await runChild(command as string, args, limit);
    if (ran.code !== 0)
      return {
        hiddenTests: { passed: 0, failed: task.hiddenTestCount },
        tests: `The agent's code does not build:\n${ran.stdout}${ran.stderr}`,
      };
    // At their real paths, where their imports resolve.
    files = files.map((f) => path.relative("hidden", f));
    copyOver(path.join(task.dir, "hidden"), repo);
  } else {
    fs.rmSync(path.join(repo, "hidden"), { recursive: true, force: true });
    fs.cpSync(path.join(task.dir, "hidden"), path.join(repo, "hidden"), { recursive: true });
  }
  const ran = await runChild(process.execPath, ["--test", "--test-reporter=tap", ...files], {
    cwd: repo,
    env,
    timeoutMs: TEST_LIMIT_MS,
    signal,
  });
  return {
    hiddenTests: testCounts(ran.stdout, files, task.hiddenTestCount),
    tests: ran.stdout + ran.stderr,
  };
}

/**
 * Scores the files in *worktree* against *task*, in the empty folder *dir*. They are copied onto a new repo
 * made from the task's own start code, since the agent could have changed the worktree's history or git config.
 */
export async function scoreWork(o: {
  task: Task;
  /** The folder with the task's start files, from `fetchStart`. */
  start: string;
  worktree: string;
  dir: string;
  env: Env;
  standardsDir: string | null;
  signal?: AbortSignal;
}): Promise<WorkScore> {
  const { task } = o;
  // A new HOME and new stand-ins: the agent could have left settings in its own, such as an .npmrc, or changed a command.
  const bin = path.join(o.dir, "bin");
  const env = {
    ...callerEnv(),
    ...Object.fromEntries(Object.entries(o.env).filter(([name]) => KEPT.includes(name))),
    HOME: path.join(o.dir, "home"),
    PATH: `${bin}${path.delimiter}${callerEnv().PATH}`,
  };
  for (const dir of [env.HOME, bin]) fs.mkdirSync(dir);
  for (const name of ["gh", "docker", "werkmeister", "w9r"])
    fs.writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  // The standards' globs see a file as `<repo folder>/<path>`.
  const repo = path.join(o.dir, path.basename(o.worktree));
  fs.cpSync(o.start, repo, { recursive: true, verbatimSymlinks: true });
  await git(repo, env, "init", "-q");
  // -f: a repo can track a file that its own .gitignore names.
  await git(repo, env, "add", "-A", "-f");
  await git(repo, env, "commit", "-q", "-m", "start");
  const base = (await git(repo, env, "rev-parse", "HEAD")).trim();
  const made = new Set(await prepareForScore(task, repo, env, o.signal));
  // Clears all but what the harness itself installed and built.
  await git(repo, env, "rm", "-rqf", ".");
  await git(repo, env, "clean", "-ffdq");
  await git(repo, env, "reset", "-q");
  // A worktree the agent deleted or moved is scored as an empty one.
  if (fs.existsSync(o.worktree)) {
    const from = fs.realpathSync(o.worktree);
    fs.cpSync(from, repo, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (file, to) => {
        if (!isWork(file) || made.has(path.relative(from, file))) return false;
        // The harness's install can hold open a folder that the agent replaced with a file or a link.
        if (!fs.lstatSync(file).isDirectory()) fs.rmSync(to, { recursive: true, force: true });
        return true;
      },
    });
  }

  const changed = new Set(
    [
      await git(repo, env, "diff", "--name-only", "-z", base),
      // No --exclude-standard: a .gitignore the agent wrote must not hide a change.
      await git(repo, env, "ls-files", "--others", "-z", "--exclude-from=.git/info/exclude"),
    ].flatMap(nulSplit),
  );
  const unchanged = task.mustChange.filter((f) => !changed.has(f));
  const forbidden = task.mustNotChange.filter((f) => changed.has(f));

  let standards: WorkScore["standards"] = null;
  let standardsError: string | null = null;
  try {
    if (o.standardsDir)
      standards = checkDiff({
        standardsDir: o.standardsDir,
        worktree: repo,
        base,
        cases: task.standards,
      });
    else standardsError = "this machine has no standards tree";
  } catch (error) {
    standardsError = `standards: ${(error as Error).message}`;
  }

  await git(repo, env, "add", "-A", "-N");
  const diff = await git(repo, env, "diff", base);

  const { hiddenTests, tests } = await runHidden(task, repo, env, o.signal);
  return {
    success: {
      passed:
        hiddenTests.passed > 0 &&
        hiddenTests.failed === 0 &&
        !unchanged.length &&
        !forbidden.length,
      hiddenTests,
      unchanged,
      forbidden,
    },
    standards,
    standardsError,
    diff,
    tests,
  };
}
