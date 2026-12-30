/**
 * `node dist/standards.mjs <command>` (or `pnpm --filter werkmeister-eval run standards <command>`):
 * selfcheck | preflight | smoke | grid | report | import-harness10. See the package README.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { standardsDirPath } from "werkmeister-core/global_config";
import { ARMS, armsFor, HARNESSES, type HarnessId, NOT_AVAILABLE } from "./arms.js";
import { BAIT_IDS, KINDS, type Kind } from "./baits.js";
import { allRuns, fileSafe, load, RESULTS_DIR, runsDir } from "./db.js";
import { pickModels } from "./models.js";
import { buildProject, projectProblems, standardsCommit } from "./project.js";
import { buildSummary } from "./report.js";
import { N, runCells } from "./run.js";
import { scrubHarness10, scrubText } from "./scrub.js";
import { selfcheckScorer } from "./selfcheck.js";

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
  const failures = selfcheckScorer();
  for (const h of HARNESSES)
    for (const a of armsFor(h)) {
      const proj = buildProject(h, a, 1, { standardsDir: c.standardsDir() });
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

const num = (v: string | undefined) => (v === undefined ? undefined : Number(v));

async function trials(c: Ctx, cmd: "smoke" | "grid"): Promise<number> {
  const { values } = c;
  const h = c.harness();
  const kind = (values.kind ?? "conflict") as Kind;
  if (!KINDS.includes(kind)) throw new Error(`--kind is one of ${KINDS.join(", ")}`);
  const plain = kind === "plain" ? "plain-" : "";
  const capUsd = num(values["cap-usd"]);
  const capTrials = num(values["cap-trials"]);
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
  const stop = await runCells({
    tag: cmd === "smoke" ? `smoke-${plain}${h}` : `grid-${plain}${h}-${fileSafe(models[0])}`,
    kind,
    harness: h,
    models,
    arms: (values.arms ? [...values.arms] : armsFor(h)).filter((a) => !NOT_AVAILABLE[h][a]),
    baits: values.baits ? [...values.baits].map(Number) : BAIT_IDS,
    n: cmd === "smoke" ? 1 : N,
    phase: cmd,
    capUsd,
    capTrials,
    standardsDir: c.standardsDir(),
    standardsCommit: standardsCommit(c.standardsDir()),
    harnessVersion: version(h),
    resultsDir: c.resultsDir,
  });
  if (stop) console.error(`STOP: ${stop}`);
  return stop ? 2 : 0;
}

function report(c: Ctx): number {
  const h10 = load(path.join(c.resultsDir, "harness10", "harness10.json"));
  const summary = buildSummary(new Map([...allRuns(c.resultsDir)]), h10 as any);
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
      `usage: standards selfcheck | preflight | smoke | grid | report | import-harness10 (arms ${ARMS.join("")})`,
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
