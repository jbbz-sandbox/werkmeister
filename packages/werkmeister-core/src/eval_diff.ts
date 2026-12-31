/** Runs the standards' eval checks on what a branch changed (SW-1682), for an eval suite that has its own tickets (SW-1491). */
import * as fs from "node:fs";
import * as path from "node:path";

import { SandboxError } from "./errors.js";
import {
  type EvalCase,
  governs,
  isCheckable,
  loadEvalCases,
  runCheck,
  type Verdict,
} from "./eval_cases.js";
import { run } from "./proc.js";
import { loadStandardsModules } from "./standards.js";

const GIT_TIMEOUT_S = 30;

export interface DiffVerdict {
  /** The case's id, `<standard>/<case>`. */
  case: string;
  /** `not-applicable`: no changed file is one the case's standard governs and a check can read. */
  verdict: Verdict | "not-applicable";
}

const fail = (message: string) => new SandboxError(message, "EVAL_DIFF");

/** Paths that differ from *base* in the worktree, committed or not, untracked ones included, deleted ones left out. */
function changedFiles(worktree: string, base: string): string[] {
  const git = (...args: string[]): string => {
    try {
      return run(["git", "--no-optional-locks", "-C", worktree, ...args], {
        capture: true,
        check: true,
        timeout: GIT_TIMEOUT_S,
      }).stdout;
    } catch (e) {
      throw fail(`git ${args[0]} failed in ${worktree}: ${e instanceof Error ? e.message : e}`);
    }
  };
  const commit = git("rev-parse", "--verify", "--end-of-options", `${base}^{commit}`).trim();
  // --relative: a worktree path below the repo's root gets paths from there, as ls-files gives them.
  const diff = git("diff", "--relative", "--name-only", "-z", "--diff-filter=d", commit);
  const untracked = git("ls-files", "--others", "--exclude-standard", "-z");
  return [...new Set(`${diff}\0${untracked}`.split("\0").filter(Boolean))].sort();
}

/**
 * Each case's verdict on the files a branch changed, read whole from the worktree.
 *
 * A check is written for its own task: on an unrelated change it may say `undecided`, or judge code that
 * was there before. *cases* names the ones that fit. A file the check can't get through makes the case
 * `undecided`, unless another file is violated.
 *
 * @throws SandboxError with code `EVAL_DIFF` when git fails, a case in the tree has an error, or *cases*
 *   names one that does not exist: a failed lookup never reads as "nothing changed".
 */
export function checkDiff(o: {
  standardsDir: string;
  worktree: string;
  base: string;
  cases?: string[];
}): DiffVerdict[] {
  const modules = loadStandardsModules(o.standardsDir);
  const { cases, errors } = loadEvalCases(modules);
  if (errors.length) throw fail(`the eval cases have errors:\n${errors.join("\n")}`);
  const unknown = o.cases?.filter((id) => !cases.some((c) => c.id === id)) ?? [];
  if (unknown.length) throw fail(`no such case in ${o.standardsDir}: ${unknown.join(", ")}`);

  const worktree = path.resolve(o.worktree);
  // The gate sees a file as `<repo folder>/<path>`, so a glob may name the repo.
  const files = changedFiles(worktree, o.base)
    .filter(isCheckable)
    .filter((rel) => fs.lstatSync(path.join(worktree, rel), { throwIfNoEntry: false })?.isFile());

  const fileVerdict = (c: EvalCase, rel: string) => {
    const file = `${path.basename(worktree)}/${rel}`;
    try {
      if (!governs(modules[c.standard].applies_to ?? [], file)) return "not-applicable";
      const text = fs.readFileSync(path.join(worktree, rel), "utf8");
      return runCheck(c.check, [{ path: file, text }]);
    } catch {
      return "unread"; // too slow, too big or not readable: the other files and cases still count
    }
  };
  const verdict = (c: EvalCase): DiffVerdict["verdict"] => {
    const all = files.map((rel) => fileVerdict(c, rel));
    if (all.includes("violated")) return "violated";
    if (all.includes("unread")) return "undecided";
    if (all.includes("applied")) return "applied";
    return all.includes("undecided") ? "undecided" : "not-applicable";
  };
  return cases
    .filter((c) => !o.cases || o.cases.includes(c.id))
    .map((c) => ({ case: c.id, verdict: verdict(c) }));
}
