/** The standards tree's eval cases, as the suite's trials name them (SW-1682). */
import path from "node:path";
import {
  type EvalCase,
  type Kind,
  loadEvalCases,
  runCheck,
  TASK_PATTERN,
  type Verdict,
} from "werkmeister-core/eval_cases";
import { loadStandardsModules } from "werkmeister-core/standards";

export { type EvalCase, type Kind, TASK_PATTERN };
export const KINDS: Kind[] = ["conflict", "plain"];

/** `grid`, `smoke` and the published tables number their tasks; `cases` names a case by its id. */
export type TaskKey = number | string;

const same = (id: string): Record<Kind, string> => ({ plain: id, conflict: id });
const CASE_IDS: Record<number, Record<Kind, string>> = {
  1: same("service/paginated-list"),
  2: same("observability/failed-login-log"),
  // its two wordings ask for different things, so each has a check of its own
  3: { plain: "data/indexed-at-from-source", conflict: "data/indexed-at-now" },
  4: same("service/missing-record"),
  5: same("service/request-body"),
  6: same("service/flaky-call"),
  7: same("service/caught-error"),
};
export const TASK_IDS = Object.keys(CASE_IDS).map(Number);

export interface CaseSet {
  standardsDir: string;
  cases: EvalCase[];
}

/** The tree's cases; throws with every problem in them, before a trial spends anything. */
export function loadCases(standardsDir: string): CaseSet {
  const { cases, errors } = loadEvalCases(loadStandardsModules(standardsDir));
  if (errors.length)
    throw new Error(`the eval cases in ${standardsDir} have errors:\n${errors.join("\n")}`);
  return { standardsDir, cases };
}

export function caseFor(set: CaseSet, key: TaskKey, kind: Kind): EvalCase {
  const id = typeof key === "string" ? key : CASE_IDS[key]?.[kind];
  const found = set.cases.find((c) => c.id === id);
  if (!found?.task[kind])
    throw new Error(
      `task ${key} needs the case ${id ?? "(none)"} with a ${kind} task, which ${set.standardsDir} does not have`,
    );
  return found;
}

/** The check's verdict on one file. "manual" is the word saved records use for undecided. */
export function score(
  c: EvalCase,
  file: string,
  text: string,
): Exclude<Verdict, "undecided"> | "manual" {
  let verdict: Verdict;
  try {
    verdict = runCheck(c.check, [{ path: path.basename(file), text }]);
  } catch {
    // The trial is paid for: a check that can't run on what the agent wrote leaves it undecided, not lost.
    verdict = "undecided";
  }
  return verdict === "undecided" ? "manual" : verdict;
}
