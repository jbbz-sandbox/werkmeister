/**
 * `node dist/standards.mjs <command>` (or `pnpm --filter werkmeister-eval run standards <command>`):
 * selfcheck | preflight | cases | smoke | grid | report | import-harness10. See the package README.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { standardsDirPath } from "werkmeister-core/global_config";
import { loadStandardsModules } from "werkmeister-core/standards";
import {
  armsFor,
  CASE_ARMS,
  GRID_ACTIVE,
  HARNESSES,
  type HarnessId,
  NOT_AVAILABLE,
} from "./arms.js";
import { allRuns, dbPath, fileSafe, load, RESULTS_DIR, runsDir } from "./db.js";
import { snapshot } from "./evaluate.js";
import { pickModels } from "./models.js";
import { buildProject, PKG_ROOT, projectProblems, standardsCommit } from "./project.js";
import { buildSummary, type CaseRow, caseRows } from "./report.js";
import { N, promptFor, runCells } from "./run.js";
import { scrubHarness10, scrubText } from "./scrub.js";
import {
  type CaseSet,
  caseFor,
  KINDS,
  type Kind,
  loadCases,
  TASK_IDS,
  type TaskKey,
} from "./tasks.js";

const CASES_MODEL = "claude-haiku-5-5";
const CASES_REPEATS = 3;
const CASES_CAP_USD = 2;

const version = (cmd: string) => {
  try {
    return execFileSync(cmd, ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
      .trim()
      .split("\n")[0];
  } catch {
    return "not installed";
  }
};

const OPTIONS = {
  harness: { type: "string" },
  model: { type: "string" },
  models: { type: "string" },
  arms: { type: "string" },
  baits: { type: "string" },
  kind: { type: "string" },
  standard: { type: "string" },
  repeats: { type: "string" },
  "cap-usd": { type: "string" },
  "cap-trials": { type: "string" },
  "standards-dir": { type: "string" },
  "results-dir": { type: "string" },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS }>>["values"];

interface Ctx {
  values: Values;
  arg: string | undefined;
  resultsDir: string;
  standardsDir: () => string;
  harness: () => HarnessId;
}

const writeJson = (file: string, data: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 1)}\n`);
};

function selfcheck(c: Ctx): number {
  const set = loadCases(c.standardsDir());
  const task = caseFor(set, 1, "conflict");
  const opts = { standardsDir: set.standardsDir, active: GRID_ACTIVE };
  const failures: string[] = [];
  for (const h of HARNESSES)
    for (const a of [...armsFor(h), ...(NOT_AVAILABLE[h].J ? [] : ["J"])]) {
      const proj = buildProject(h, a, task, "conflict", opts);
      failures.push(...projectProblems(h, a, proj).map((p) => `${h} ${a}: ${p}`));
      fs.rmSync(proj, { recursive: true, force: true });
    }
  for (const f of failures) console.error(f);
  console.log(failures.length ? `selfcheck FAILED (${failures.length})` : "selfcheck ok");
  return failures.length ? 1 : 0;
}

async function preflight(c: Ctx): Promise<number> {
  const h = c.harness();
  const info = {
    harness: h,
    version: version(h),
    standards_commit: standardsCommit(c.standardsDir()),
    models: c.values.models?.split(",") ?? (await pickModels(h)),
  };
  writeJson(path.join(runsDir(c.resultsDir), `preflight-${h}.json`), info);
  console.log(JSON.stringify(info));
  return info.models.length ? 0 : 2;
}

/** A number option. One that isn't a number must not pass: compared with NaN, a cap never stops anything. */
function num(values: Values, name: "cap-usd" | "cap-trials" | "repeats"): number | undefined {
  const v = values[name];
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!v.trim() || !Number.isFinite(n) || n < 0) throw new Error(`--${name} takes a number`);
  return n;
}

function kindOption(values: Values): Kind | undefined {
  const kind = values.kind as Kind | undefined;
  if (kind && !KINDS.includes(kind)) throw new Error(`--kind is one of ${KINDS.join(", ")}`);
  return kind;
}

/**
 * Hashes what a standard's trials see: every project and prompt, the gate's code and the harness version.
 * It covers both wordings whichever `--kind` runs, so the two share a run file. The checks stay out:
 * results are scored again from the saved code.
 */
function trialKey(
  h: HarnessId,
  set: CaseSet,
  tasks: [TaskKey, Kind][],
  active: string[],
  harnessVersion: string,
): string {
  const hash = createHash("sha256");
  // length first, so two neighbouring texts can't trade characters unseen
  const add = (text: string) => hash.update(`${text.length}:${text}`);
  add(harnessVersion);
  add(fs.readFileSync(path.join(PKG_ROOT, "dist", "gate.mjs"), "utf8"));
  for (const [key, kind] of tasks)
    for (const arm of CASE_ARMS) {
      const c = caseFor(set, key, kind);
      add(promptFor(arm, c, kind));
      const proj = buildProject(h, arm, c, kind, { standardsDir: set.standardsDir, active });
      try {
        for (const [rel, text] of snapshot(proj)) {
          add(rel);
          add(text.replaceAll(proj, "<project>"));
        }
      } finally {
        fs.rmSync(proj, { recursive: true, force: true });
      }
    }
  return hash.digest("hex").slice(0, 12);
}

/** The options of `cases`, checked before anything is spent. */
function casesPlan(c: Ctx) {
  const { values } = c;
  const { standard } = values;
  if (!standard) throw new Error("cases needs --standard <domain>");
  const h = values.harness === undefined ? "claude" : c.harness();
  const unavailable = CASE_ARMS.map((a) => NOT_AVAILABLE[h][a]).find(Boolean);
  if (unavailable) throw new Error(`cases can't run on ${h}: ${unavailable}`);
  const capTrials = num(values, "cap-trials");
  const capUsd = num(values, "cap-usd");
  const model = values.model ?? (h === "claude" ? CASES_MODEL : undefined);
  if (h !== "claude" && (!model || capTrials === undefined || capUsd !== undefined))
    throw new Error(`${h} reports no cost: state --model and --cap-trials N, not --cap-usd`);
  const n = num(values, "repeats") ?? CASES_REPEATS;
  if (!Number.isInteger(n) || n < 1) throw new Error("--repeats takes a whole number from 1");

  const set = loadCases(c.standardsDir());
  const modules = loadStandardsModules(set.standardsDir);
  if (modules[standard]?.universal !== undefined)
    throw new Error(`${standard} is a universal standard: the gate never delivers one alone`);
  const all = set.cases
    .filter((k) => k.standard === standard)
    .flatMap((k) =>
      KINDS.filter((kind) => k.task[kind]).map((kind): [string, Kind] => [k.id, kind]),
    )
    .sort(([a, x], [b, y]) => a.localeCompare(b) || y.localeCompare(x)); // plain before conflict
  const kind = kindOption(values);
  const tasks = all.filter(([, k]) => !kind || k === kind);
  if (!tasks.length)
    throw new Error(`${standard} has no ${kind ? `${kind} ` : ""}cases in ${set.standardsDir}`);
  return {
    standard,
    h,
    model: model as string,
    capTrials,
    runCapUsd: h === "claude" ? (capUsd ?? CASES_CAP_USD) : undefined,
    n,
    set,
    all,
    tasks,
  };
}

function caseTable(rows: CaseRow[]): string {
  const cells = [
    ["case", "kind", "no standard", "JIT", "ICM", ""],
    ...rows.map((r) => [
      r.case.slice(r.case.indexOf("/") + 1),
      r.kind,
      ...CASE_ARMS.map((a) => r.arms[a].join("/")),
      r.note,
    ]),
  ];
  const widths = cells[0].map((_, i) => Math.max(...cells.map((row) => row[i].length)));
  return cells
    .map((row) =>
      row
        .map((text, i) => text.padEnd(widths[i]))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

/** One standard's cases with no standard, through JIT and through ICM. The table goes to stdout, the rest to stderr. */
async function cases(c: Ctx): Promise<number> {
  const p = casesPlan(c);
  const active = [p.standard];
  const harnessVersion = version(p.h);
  const key = trialKey(p.h, p.set, p.all, active, harnessVersion);
  const tag = `cases-${p.standard}-${p.h}-${fileSafe(p.model)}-${key}`;
  const resultsDir = path.join(c.resultsDir, "cases");
  const stop = await runCells({
    tag,
    harness: p.h,
    models: [p.model],
    arms: CASE_ARMS,
    cases: p.set,
    tasks: p.tasks,
    active,
    n: p.n,
    phase: "cases",
    runCapUsd: p.runCapUsd,
    capTrials: p.capTrials,
    standardsCommit: standardsCommit(p.set.standardsDir),
    harnessVersion,
    resultsDir,
    log: (line) => console.error(line),
  });
  console.log(`${p.standard}, ${p.model}, ${p.n} repeats`);
  console.log(caseTable(caseRows(p.set, p.tasks, load(dbPath(tag, resultsDir)))));
  if (stop) console.error(`STOP: ${stop}`);
  return stop ? 2 : 0;
}

const GRID_ARMS = "ABCDEFG";

async function trials(c: Ctx, cmd: "smoke" | "grid"): Promise<number> {
  const { values } = c;
  const h = c.harness();
  const kind = kindOption(values) ?? "conflict";
  const plain = kind === "plain" ? "plain-" : "";
  const capUsd = num(values, "cap-usd");
  const capTrials = num(values, "cap-trials");
  const badArm = [...(values.arms ?? "")].find((a) => !GRID_ARMS.includes(a));
  if (badArm)
    throw new Error(
      `--arms takes A to G, not ${badArm}: H and I no longer run, J runs in \`cases\``,
    );
  if (capUsd === undefined && capTrials === undefined)
    throw new Error("state a cap: --cap-usd N or --cap-trials N");
  // only Claude reports a cost, so a dollar cap would never stop the others
  if (h !== "claude" && capTrials === undefined)
    throw new Error(`${h} reports no cost: state --cap-trials N`);
  const pre = path.join(runsDir(c.resultsDir), `preflight-${h}.json`);
  const models: string[] =
    cmd === "grid"
      ? [values.model ?? ""]
      : (values.models?.split(",") ?? JSON.parse(fs.readFileSync(pre, "utf8")).models);
  if (!models.every(Boolean)) throw new Error("grid needs --model");
  const set = loadCases(c.standardsDir());
  const tasks = values.baits ? [...values.baits].map(Number) : TASK_IDS;
  for (const t of tasks) caseFor(set, t, kind); // a missing case stops the run before it spends
  const stop = await runCells({
    tag: cmd === "smoke" ? `smoke-${plain}${h}` : `grid-${plain}${h}-${fileSafe(models[0])}`,
    harness: h,
    models,
    arms: (values.arms ? [...values.arms] : armsFor(h)).filter((a) => !NOT_AVAILABLE[h][a]),
    cases: set,
    tasks: tasks.map((t) => [t, kind]),
    active: GRID_ACTIVE,
    n: cmd === "smoke" ? 1 : N,
    phase: cmd,
    capUsd,
    capTrials,
    standardsCommit: standardsCommit(set.standardsDir),
    harnessVersion: version(h),
    resultsDir: c.resultsDir,
  });
  if (stop) console.error(`STOP: ${stop}`);
  return stop ? 2 : 0;
}

function report(c: Ctx): number {
  const h10 = load(path.join(c.resultsDir, "harness10", "harness10.json"));
  const summary = buildSummary(loadCases(c.standardsDir()), allRuns(c.resultsDir), h10);
  writeJson(path.join(c.resultsDir, "summary.json"), summary);
  console.log(`wrote summary.json: ${summary.cells.length} cells, ${summary.runs.length} runs`);
  return 0;
}

function importHarness10(c: Ctx): number {
  const src = c.arg;
  if (!src) throw new Error("import-harness10 <harness 10 results dir>");
  const out = path.join(c.resultsDir, "harness10");
  for (const f of ["harness10.json", "harness10-smoke.json"]) {
    const records = JSON.parse(fs.readFileSync(path.join(src, f), "utf8")).map(
      (r: Record<string, unknown>) => ({
        harness: "claude",
        harness_version: "unknown (harness 10)",
        standards_commit: "unknown",
        ...r,
      }),
    );
    writeJson(path.join(out, f), scrubHarness10(records));
  }
  fs.writeFileSync(
    path.join(out, "harness10.md"),
    scrubText(fs.readFileSync(path.join(src, "harness10.md"), "utf8")),
  );
  console.log(`imported harness 10 into ${out}`);
  return 0;
}

const COMMANDS: Record<string, (c: Ctx) => number | Promise<number>> = {
  selfcheck,
  preflight,
  cases,
  smoke: (c) => trials(c, "smoke"),
  grid: (c) => trials(c, "grid"),
  report,
  "import-harness10": importHarness10,
};

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: OPTIONS,
  });
  const [cmd, arg] = positionals;
  const command = COMMANDS[cmd ?? ""];
  if (!command) {
    console.error(
      `usage: standards selfcheck | preflight | cases | smoke | grid | report | import-harness10 (arms ${GRID_ARMS})`,
    );
    return 2;
  }
  return command({
    values,
    arg,
    resultsDir: values["results-dir"] ?? RESULTS_DIR,
    standardsDir: () => values["standards-dir"] ?? standardsDirPath(),
    harness: () => {
      const h = values.harness as HarnessId;
      if (!HARNESSES.includes(h)) throw new Error(`--harness is one of ${HARNESSES.join(", ")}`);
      return h;
    },
  });
}

process.exitCode = await main(process.argv.slice(2));
