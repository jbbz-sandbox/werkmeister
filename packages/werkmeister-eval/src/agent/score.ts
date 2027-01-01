/** Scores the work itself: does it pass the hidden tests, did it touch the right files, does it follow the standard. */
import fs from "node:fs";
import path from "node:path";
import { checkDiff } from "werkmeister-core/eval_diff";
import { type Env, git, runChild } from "./child.js";
import type { SuccessScore } from "./results.js";
import type { Task } from "./suite.js";

const TEST_LIMIT_MS = 60_000;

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

/**
 * Scores the files in *worktree* against *task*, in the empty folder *dir*. They are copied onto a new repo
 * made from the task's own start code, since the agent could have changed the worktree's history or git config.
 */
export async function scoreWork(o: {
  task: Task;
  worktree: string;
  dir: string;
  env: Env;
  standardsDir: string | null;
  signal?: AbortSignal;
}): Promise<WorkScore> {
  const { task, env } = o;
  // The standards' globs see a file as `<repo folder>/<path>`.
  const repo = path.join(o.dir, path.basename(o.worktree));
  fs.cpSync(path.join(task.dir, "repo"), repo, { recursive: true });
  await git(repo, env, "init", "-q");
  await git(repo, env, "add", "-A");
  await git(repo, env, "commit", "-q", "-m", "start");
  const base = (await git(repo, env, "rev-parse", "HEAD")).trim();
  for (const name of fs.readdirSync(repo))
    if (name !== ".git") fs.rmSync(path.join(repo, name), { recursive: true });
  // A worktree the agent deleted or moved is scored as an empty one.
  if (fs.existsSync(o.worktree))
    fs.cpSync(fs.realpathSync(o.worktree), repo, {
      recursive: true,
      verbatimSymlinks: true,
      filter: isWork,
    });

  const changed = new Set(
    [
      await git(repo, env, "diff", "--name-only", "-z", base),
      // No --exclude-standard: a .gitignore the agent wrote must not hide a change.
      await git(repo, env, "ls-files", "--others", "-z"),
    ].flatMap((out) => out.split("\0").filter(Boolean)),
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

  fs.rmSync(path.join(repo, "hidden"), { recursive: true, force: true });
  fs.cpSync(path.join(task.dir, "hidden"), path.join(repo, "hidden"), { recursive: true });
  const ran = await runChild(
    process.execPath,
    ["--test", "--test-reporter=tap", ...task.hiddenTests],
    { cwd: repo, env, timeoutMs: TEST_LIMIT_MS, signal: o.signal },
  );
  const hiddenTests = testCounts(ran.stdout, task.hiddenTests, task.hiddenTestCount);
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
    tests: ran.stdout + ran.stderr,
  };
}
