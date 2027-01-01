/**
 * A suite is a folder of tasks; each holds `task.yaml`, `repo/` (the starting code) and `hidden/` (tests the agent
 * never sees). A replayed ticket has no `repo/`: its `replay` names the commit to start from.
 */
import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { AgentEvalError } from "./errors.js";

export const WORK_TYPES = ["bugfix", "feature", "refactor"] as const;

/** A ticket that already merged, started again from the commit before its fix. */
export interface Replay {
  /** For people: the agent is never given it. */
  issue: string;
  /** The ticket's text is the one its tracker held at this time, before the work began. */
  frozenAt: string;
  repo: string;
  commit: string;
  /** Commands as argument lists, run with no shell. */
  install: string[];
  build: string[];
  /** The service's test command in the workspace: the gate runs it in a shell. */
  test: string;
}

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
  /** null for a made-up task, whose start code is in `repo/`. */
  replay: Replay | null;
}

const TEXTS = ["title", "work_type", "ticket"];
const LISTS = ["hidden_tests", "must_change", "must_not_change", "standards"];
const KEYS = [...TEXTS, ...LISTS, "hidden_test_count", "replay"];

const REPLAY_TEXTS = ["issue", "frozen_at", "repo", "commit", "test"];
const REPLAY_COMMANDS = ["install", "build"];
const REPLAY_KEYS = [...REPLAY_TEXTS, ...REPLAY_COMMANDS];

/** What would lead the agent to the real fix, in its usual forms: a person reads the text too. */
const PR_REFERENCE = /github\.com|pulls?\/\d+|\b(?:PRs?|pull requests?)[ -]?#?\d+/i;

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const inside = (dir: string, file: string): boolean => file.startsWith(dir + path.sep);

/** *rel* resolved under *dir*, symlinks followed when it exists; null when it leaves *dir*. */
function within(dir: string, rel: string): string | null {
  const file = path.resolve(dir, rel);
  if (!inside(dir, file)) return null;
  if (!fs.existsSync(file)) return file;
  const real = fs.realpathSync(file);
  return inside(fs.realpathSync(dir), real) ? real : null;
}

function loadReplay(task: Record<string, unknown>, fail: (why: string) => Error): Replay {
  if (PR_REFERENCE.test(`${task.title}\n${task.ticket}`))
    throw fail("the title or ticket names a pull request or links to GitHub");
  const fields = task.replay;
  if (!isMap(fields)) throw fail("replay is not a map of fields");
  const unknown = Object.keys(fields).filter((k) => !REPLAY_KEYS.includes(k));
  if (unknown.length) throw fail(`unknown key replay.${unknown.join(", replay.")}`);
  const text = (k: string): string => {
    const value = fields[k];
    if (typeof value !== "string" || !value.trim()) throw fail(`replay.${k} must be text`);
    return value;
  };
  const command = (k: string): string[] => {
    const value = fields[k];
    if (!Array.isArray(value) || !value.length || value.some((v) => typeof v !== "string" || !v))
      throw fail(`replay.${k} must be a list of texts, the command first`);
    return value;
  };
  const commit = text("commit");
  if (!/^[0-9a-f]{40}$/.test(commit)) throw fail("replay.commit must be a full commit SHA");
  const repo = text("repo");
  // Any other form could be an option, or one of git's that runs a command (`ext::`).
  if (!repo.startsWith("https://") && !path.isAbsolute(repo))
    throw fail("replay.repo must be an https:// URL or an absolute path");
  return {
    issue: text("issue"),
    frozenAt: text("frozen_at"),
    repo,
    commit,
    install: command("install"),
    build: command("build"),
    test: text("test"),
  };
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
  if (!isMap(data)) throw fail("is not a map of fields");

  const unknown = Object.keys(data).filter((k) => !KEYS.includes(k));
  if (unknown.length) throw fail(`unknown key ${unknown.join(", ")}`);
  for (const k of TEXTS)
    if (typeof data[k] !== "string" || !data[k].trim()) throw fail(`${k} must be text`);
  for (const k of LISTS)
    if (!Array.isArray(data[k]) || data[k].some((v) => typeof v !== "string" || !v))
      throw fail(`${k} must be a list of texts`);
  const workType = WORK_TYPES.find((t) => t === data.work_type);
  if (!workType) throw fail(`work_type must be one of ${WORK_TYPES.join(", ")}`);

  const hasRepo = fs.existsSync(path.join(dir, "repo"));
  if (hasRepo === (data.replay !== undefined))
    throw fail("needs either a repo/ folder or replay, and not both");
  const replay = hasRepo ? null : loadReplay(data, fail);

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
  // A replay has no repo/ here, so its paths are checked as text only.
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
    replay,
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
