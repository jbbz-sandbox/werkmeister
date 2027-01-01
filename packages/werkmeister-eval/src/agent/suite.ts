/** A suite is a folder of tasks; each holds `task.yaml`, `repo/` (the starting code) and `hidden/` (tests the agent never sees). */
import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { AgentEvalError } from "./errors.js";

export const WORK_TYPES = ["bugfix", "feature", "refactor"] as const;

export interface Task {
  /** The folder's name. */
  id: string;
  dir: string;
  title: string;
  workType: (typeof WORK_TYPES)[number];
  ticket: string;
  /** Paths from the task folder, all under `hidden/`. */
  hiddenTests: string[];
  /** How many tests those files hold: fewer that report means the code under test ended the process. */
  hiddenTestCount: number;
  /** Paths from the repo's root, as the next one. */
  mustChange: string[];
  mustNotChange: string[];
  /** Standards' eval cases that fit this task's diff, `<standard>/<case>`. */
  standards: string[];
}

const TEXTS = ["title", "work_type", "ticket"];
const LISTS = ["hidden_tests", "must_change", "must_not_change", "standards"];
const KEYS = [...TEXTS, ...LISTS, "hidden_test_count"];

const inside = (dir: string, file: string): boolean => file.startsWith(dir + path.sep);

/** *rel* resolved under *dir*, symlinks followed when it exists; null when it leaves *dir*. */
function within(dir: string, rel: string): string | null {
  const file = path.resolve(dir, rel);
  if (!inside(dir, file)) return null;
  if (!fs.existsSync(file)) return file;
  const real = fs.realpathSync(file);
  return inside(fs.realpathSync(dir), real) ? real : null;
}

function loadTask(suiteDir: string, id: string): Task {
  const dir = path.join(suiteDir, id);
  const file = path.join(dir, "task.yaml");
  const fail = (why: string, cause?: unknown) =>
    new AgentEvalError(`${file}: ${why}`, "EVAL_SUITE", { cause });
  let data: Record<string, unknown>;
  try {
    data = parse(fs.readFileSync(file, "utf8"));
  } catch (cause) {
    throw fail("cannot be read as YAML", cause);
  }
  if (typeof data !== "object" || data === null || Array.isArray(data))
    throw fail("is not a map of fields");

  const unknown = Object.keys(data).filter((k) => !KEYS.includes(k));
  if (unknown.length) throw fail(`unknown key ${unknown.join(", ")}`);
  for (const k of TEXTS)
    if (typeof data[k] !== "string" || !data[k].trim()) throw fail(`${k} must be text`);
  for (const k of LISTS)
    if (!Array.isArray(data[k]) || data[k].some((v) => typeof v !== "string" || !v))
      throw fail(`${k} must be a list of texts`);
  const workType = WORK_TYPES.find((t) => t === data.work_type);
  if (!workType) throw fail(`work_type must be one of ${WORK_TYPES.join(", ")}`);

  const hiddenTests = data.hidden_tests as string[];
  if (!hiddenTests.length) throw fail("hidden_tests names no file");
  for (const rel of hiddenTests) {
    const test = within(path.join(dir, "hidden"), path.relative("hidden", rel));
    if (!test) throw fail(`hidden_tests: ${rel} is outside hidden/`);
    if (!fs.existsSync(test)) throw fail(`hidden_tests: ${rel} does not exist`);
  }
  const hiddenTestCount = Number(data.hidden_test_count);
  if (!Number.isInteger(data.hidden_test_count) || hiddenTestCount < 1)
    throw fail("hidden_test_count must be a whole number from 1");
  const mustChange = data.must_change as string[];
  const mustNotChange = data.must_not_change as string[];
  for (const rel of [...mustChange, ...mustNotChange])
    if (!within(path.join(dir, "repo"), rel)) throw fail(`${rel} is outside the repo`);

  return {
    id,
    dir,
    title: data.title as string,
    workType,
    ticket: data.ticket as string,
    hiddenTests,
    hiddenTestCount,
    mustChange,
    mustNotChange,
    standards: data.standards as string[],
  };
}

/** Every task of the suite in *dir*, by folder name. */
export function loadSuite(dir: string): Task[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (cause) {
    throw new AgentEvalError(`no suite at ${dir}`, "EVAL_SUITE", { cause });
  }
  const ids = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  if (!ids.length) throw new AgentEvalError(`the suite at ${dir} has no tasks`, "EVAL_SUITE");
  return ids.map((id) => loadTask(dir, id));
}
