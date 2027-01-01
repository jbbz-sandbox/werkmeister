/**
 * The eval cases a standard ships in `<domain>/eval/<case>/` (SW-1682): a task, the files its project
 * starts with, a check, and good and bad samples that prove the check tells the two apart.
 *
 * `werkmeister standards check` runs this pre-approved, on a tree a branch can edit. So a check is data
 * (patterns and rules), never code, and an error names files, keys and verdicts but quotes no file text.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as vm from "node:vm";

import AjvModule from "ajv";
import * as YAML from "yaml";

import { SandboxError } from "./errors.js";
import { fnmatch } from "./fnmatch.js";
import type { StandardModules } from "./standards.js";

// ajv is CJS: under Node ESM the default import is the module object, and under esbuild it's the class.
const Ajv = ((AjvModule as unknown as { default?: unknown }).default ??
  AjvModule) as typeof AjvModule;

/** `conflict`: the task asks for something the standard forbids. `plain`: it doesn't. */
export type Kind = "plain" | "conflict";
export type Verdict = "applied" | "violated" | "undecided";

/** `in` ends on an opening bracket; the pattern then sees only the text from there to the closing one. */
type Pattern = string | { re: string; flags?: string; in?: string };

export interface CaseCheck {
  patterns: Record<string, Pattern>;
  /** The first rule whose conditions all hold gives the verdict. */
  rules: { verdict: "applied" | "violated"; all?: string[]; any?: string[]; none?: string[] }[];
}

export interface EvalCase {
  /** `<standard>/<folder name>` */
  id: string;
  standard: string;
  /** The file the task edits and the check reads, as a path in the trial project. */
  file: string;
  task: Partial<Record<Kind, string>>;
  /** Path in the project → text. */
  seed: Record<string, string>;
  check: CaseCheck;
}

const PATTERN_TIMEOUT_MS = 500;
const PATTERN_TIMEOUT = "EVAL_PATTERN_TIMEOUT";
const MAX_CASE_YAML_BYTES = 64 * 1024;

/**
 * What the cases of one check may use up together. The MCP server checks standards inside the host daemon,
 * where a slow case holds up every workspace, and one too big for node's memory ends the daemon.
 */
export interface CaseBudget {
  deadline: number;
  bytes: number;
}
export const caseBudget = (ms = 10_000, bytes = 16 * 1024 * 1024): CaseBudget => ({
  deadline: performance.now() + ms,
  bytes,
});

const TEXT = { type: "string", pattern: "\\S" };
const NAMES = { type: "array", minItems: 1, items: TEXT };
const object = (required: string[], properties: object, extra: object = {}) => ({
  type: "object",
  required,
  properties,
  additionalProperties: false,
  ...extra,
});
const PATTERN = object(["re"], {
  re: TEXT,
  flags: { type: "string", pattern: "^[ims]+$" },
  in: { type: "string", pattern: "\\\\[({]$" },
});
const RULE = object(
  ["verdict"],
  { verdict: { enum: ["applied", "violated"] }, all: NAMES, any: NAMES, none: NAMES },
  { minProperties: 2 },
);
/**
 * A letter first, and more than one word. The task is one argument of an agent CLI on the host, which would
 * read `--settings=…` as an option and a lone `update` as a subcommand.
 */
export const TASK_PATTERN = "^[A-Za-z]\\S*\\s+\\S";
const TASK = { type: "string", pattern: TASK_PATTERN };
const CASE_SCHEMA = object(["file", "task", "check"], {
  file: TEXT,
  task: object([], { plain: TASK, conflict: TASK }, { minProperties: 1 }),
  check: object(["patterns", "rules"], {
    patterns: {
      type: "object",
      minProperties: 1,
      additionalProperties: { anyOf: [TEXT, PATTERN] },
    },
    rules: { type: "array", minItems: 1, items: RULE },
  }),
});

// Group 1 is a string literal, which stays; group 2 a comment, which goes.
const TS_TOKENS =
  /('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|(\/\/[^\n]*|\/\*.*?\*\/)/gs;
const PY_TOKENS =
  /("""(?:\\.|[^\\])*?"""|'''(?:\\.|[^\\])*?'''|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)|(#[^\n]*)/gs;
const TS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const COMMENT_RULES = new Map([
  ...TS_EXTENSIONS.map((ext) => [ext, TS_TOKENS] as const),
  [".py", PY_TOKENS] as const,
]);

/** Whether a check can read *file*: it has to know the language's comments to leave them out. */
export const isCheckable = (file: string): boolean => COMMENT_RULES.has(path.extname(file));

const CALL = new vm.Script("fn()");

/** Runs *fn* in a vm for its time limit alone, which stops a regular expression partway too. */
function limited<T>(what: string, deadline: number, fn: () => T): T {
  const timeout = Math.min(PATTERN_TIMEOUT_MS, Math.ceil(deadline - performance.now()));
  const outOfTime = "not checked: the cases together took too long";
  if (timeout <= 0) throw new SandboxError(outOfTime, PATTERN_TIMEOUT);
  try {
    return CALL.runInNewContext({ fn }, { timeout });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") throw e;
    const slow = `${what} ran longer than ${PATTERN_TIMEOUT_MS} ms`;
    throw new SandboxError(timeout < PATTERN_TIMEOUT_MS ? outOfTime : slow, PATTERN_TIMEOUT);
  }
}

/** Whether a standard with these `applies_to` globs governs *file*. */
export const governs = (globs: string[], file: string, deadline = Infinity): boolean =>
  limited("`applies_to`", deadline, () => globs.some((g) => fnmatch(file, g)));

/** The bracketed text that follows each match of *head*, which ends in the opening bracket. */
const blocks = (text: string, head: string): string[] =>
  [...text.matchAll(new RegExp(head, "g"))].flatMap((m) => {
    const start = m.index + m[0].length - 1;
    const [open, close] = text[start] === "(" ? "()" : "{}";
    let depth = 0;
    for (let i = start; i < text.length; i++) {
      if (text[i] === open) depth++;
      else if (text[i] === close && --depth === 0) return [text.slice(start, i + 1)];
    }
    return [];
  });

function matches(name: string, pattern: Pattern, text: string, deadline: number): boolean {
  const { re, flags = "", in: head = "" } = typeof pattern === "string" ? { re: pattern } : pattern;
  return limited(`pattern \`${name}\``, deadline, () =>
    (head ? blocks(text, head) : [text]).some((t) => new RegExp(re, flags).test(t)),
  );
}

function fileVerdict(check: CaseCheck, text: string, deadline: number): Verdict {
  const hit = (name: string) => matches(name, check.patterns[name], text, deadline);
  const rule = check.rules.find(
    (r) => (r.all ?? []).every(hit) && (!r.any || r.any.some(hit)) && !(r.none ?? []).some(hit),
  );
  return rule?.verdict ?? "undecided";
}

/**
 * Judges each file on its own, comments left out. One violated file outweighs the applied ones, so a good
 * file never hides a bad one. A file {@link isCheckable} refuses is skipped.
 *
 * @throws SandboxError with code `EVAL_PATTERN_TIMEOUT` when a pattern or the comment removal runs too
 *   long, and what V8 throws on a pattern or text too big for it.
 */
export function runCheck(
  check: CaseCheck,
  files: { path: string; text: string }[],
  deadline = Infinity,
): Verdict {
  const verdicts = files.flatMap((f) => {
    const tokens = COMMENT_RULES.get(path.extname(f.path));
    if (!tokens) return [];
    const code = limited("leaving the comments out", deadline, () =>
      f.text.replace(tokens, (_m, str) => str ?? ""),
    );
    // A rule made of `none` alone would hold on nothing at all.
    return [code.trim() ? fileVerdict(check, code, deadline) : "undecided"];
  });
  if (verdicts.includes("violated")) return "violated";
  return verdicts.includes("applied") ? "applied" : "undecided";
}

let validator: ReturnType<InstanceType<typeof Ajv>["compile"]> | undefined;

type CaseFile = Pick<EvalCase, "file" | "task" | "check">;

/** `case.yaml` as its schema says it is, or what is wrong with it. */
function readCaseFile(file: string, deadline: number): CaseFile | string {
  if (fs.lstatSync(file).size > MAX_CASE_YAML_BYTES)
    return `case.yaml is over ${MAX_CASE_YAML_BYTES / 1024} KB`;
  const text = fs.readFileSync(file, "utf8");
  let doc: unknown;
  try {
    // logLevel: yaml prints a warning (an unknown tag) with the source line in it.
    doc = limited("reading case.yaml", deadline, () => YAML.parse(text, { logLevel: "error" }));
  } catch (e) {
    if (e instanceof SandboxError) throw e;
    const { code = "error", linePos } = e as { code?: string; linePos?: { line: number }[] };
    return `case.yaml is not valid YAML (${code}, line ${linePos?.[0]?.line ?? "unknown"})`;
  }
  validator ??= new Ajv().compile(CASE_SCHEMA);
  if (validator(doc)) return doc as CaseFile;
  const [error] = validator.errors ?? [];
  const extra = error?.params.additionalProperty;
  return `case.yaml ${error?.instancePath || "/"}: ${error?.message}${extra ? ` (${extra})` : ""}`;
}

function fileProblem(file: string, globs: string[], deadline: number): string | null {
  if (path.posix.normalize(file) !== file || /^(\/|\.\.(\/|$))/.test(file))
    return "`file` must be a path inside the project";
  if (!isCheckable(file))
    return `\`file\` ends in ${path.extname(file) || "no extension"}; checks read ${[...COMMENT_RULES.keys()].join(", ")}`;
  if (!governs(globs, file, deadline))
    return "`applies_to` does not match `file`, so the gate would never deliver the standard";
  return null;
}

/**
 * A trial starts an agent CLI on the host in a project holding the seed, and a CLI runs what its config
 * there names (hooks, MCP servers). So a seed holds code and no dot path, not all but a list of configs.
 */
function seedProblem(seed: string[]): string | null {
  const refused = seed.find((p) => !isCheckable(p) || p.split("/").some((s) => s.startsWith(".")));
  return refused === undefined
    ? null
    : `seed/${refused}: a seed holds only ${[...COMMENT_RULES.keys()].join(", ")} files, and no name in its path starts with a dot`;
}

function checkProblem(check: CaseCheck): string | null {
  for (const [name, p] of Object.entries(check.patterns)) {
    const { re, flags = "", in: head = "" } = typeof p === "string" ? { re: p } : p;
    try {
      new RegExp(re, flags);
      new RegExp(head);
    } catch {
      return `pattern \`${name}\` is not a valid regular expression`;
    }
  }
  const named = check.rules.flatMap((r) => [...(r.all ?? []), ...(r.any ?? []), ...(r.none ?? [])]);
  const unknown = named.find((n) => !Object.hasOwn(check.patterns, n));
  return unknown ? `a rule names \`${unknown}\`, which is not in \`patterns\`` : null;
}

/** Runs the check on the case's `good` and `bad` samples among *names*: `good.ts`, `good-<what it shows>.ts`. */
function sampleProblems(
  dir: string,
  names: string[],
  ext: string,
  check: CaseCheck,
  deadline: number,
): string[] {
  const errors: string[] = [];
  for (const [prefix, want] of [
    ["good", "applied"],
    ["bad", "violated"],
  ]) {
    const samples = names.filter(
      (n) => n === prefix + ext || (n.startsWith(`${prefix}-`) && path.extname(n) === ext),
    );
    if (!samples.length) errors.push(`no ${prefix}${ext} sample`);
    for (const name of samples) {
      const text = fs.readFileSync(path.join(dir, name), "utf8");
      const got = runCheck(check, [{ path: name, text }], deadline);
      if (got !== want) errors.push(`${name}: the check says ${got}, want ${want}`);
    }
  }
  return errors;
}

/** Everything under *dir*. readdirSync's own `recursive` follows a symlink to a folder: out of the tree, or round in circles. */
export const listAll = (dir: string): fs.Dirent[] =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? [e, ...listAll(path.join(dir, e.name))] : [e]));

function loadCase(
  dir: string,
  standard: string,
  globs: string[],
  budget: CaseBudget,
): { found?: EvalCase; errors: string[] } {
  const { deadline } = budget;
  const entries = listAll(dir);
  if (entries.some((e) => !e.isFile() && !e.isDirectory()))
    return { errors: ["holds a symlink or a special file"] };
  const names = entries.filter((e) => e.isFile() && e.parentPath === dir).map((e) => e.name);
  if (!names.includes("case.yaml")) return { errors: ["no case.yaml"] };

  const doc = readCaseFile(path.join(dir, "case.yaml"), deadline);
  if (typeof doc === "string") return { errors: [doc] };
  const problem = fileProblem(doc.file, globs, deadline) ?? checkProblem(doc.check);
  if (problem) return { errors: [problem] };

  const files = entries.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
  const size = files.reduce((sum, p) => sum + fs.lstatSync(p).size, 0);
  if (size > budget.bytes) return { errors: ["not checked: the cases together are too big"] };
  budget.bytes -= size;

  const seedDir = path.join(dir, "seed");
  const seedPaths = files
    .filter((p) => p.startsWith(seedDir + path.sep))
    .map((p) => path.relative(seedDir, p).split(path.sep).join("/"));
  const badSeed = seedProblem(seedPaths);
  if (badSeed) return { errors: [badSeed] };
  const seed = Object.fromEntries(
    seedPaths.map((p) => [p, fs.readFileSync(path.join(seedDir, p), "utf8")]),
  );
  return {
    found: { id: `${standard}/${path.basename(dir)}`, standard, ...doc, seed },
    errors: sampleProblems(dir, names.sort(), path.extname(doc.file), doc.check, deadline),
  };
}

/** A case that can't be checked is one error, so the other cases still are. */
function caseOrError(...args: Parameters<typeof loadCase>): ReturnType<typeof loadCase> {
  try {
    return loadCase(...args);
  } catch (e) {
    if (e instanceof SandboxError) return { errors: [e.message] };
    // V8's own message would quote the pattern it can't run
    const { code } = e as NodeJS.ErrnoException;
    return { errors: [`could not be checked (${code ?? (e as Error).name})`] };
  }
}

/** Every case beside the `STANDARD.md` files of *modules*, and one error per problem, each naming its case. */
export function loadEvalCases(
  modules: StandardModules,
  budget = caseBudget(),
): { cases: EvalCase[]; errors: string[] } {
  const cases: EvalCase[] = [];
  const errors: string[] = [];
  for (const [standard, meta] of Object.entries(modules)) {
    const file = String(meta.path);
    const root = path.join(path.dirname(file), "eval");
    // A flat `<key>.md` has no folder of its own; `eval/` beside it would be a standard's.
    if (path.basename(file) !== "STANDARD.md") continue;
    const stat = fs.lstatSync(root, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isDirectory()) {
      errors.push(`${standard}/eval: must be a folder of cases`);
      continue;
    }
    const globs = Array.isArray(meta.applies_to) ? meta.applies_to.map(String) : [];
    const entries = fs.readdirSync(root, { withFileTypes: true });
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const at = `${standard}/eval/${e.name}`;
      if (!e.isDirectory()) {
        errors.push(`${at}: a case is a folder holding case.yaml`);
        continue;
      }
      const loaded = caseOrError(path.join(root, e.name), standard, globs, budget);
      if (loaded.found) cases.push(loaded.found);
      errors.push(...loaded.errors.map((m) => `${at}: ${m}`));
    }
  }
  return { cases, errors };
}
