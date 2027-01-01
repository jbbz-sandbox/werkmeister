/**
 * SW-1744: the gate's `coverage` row. It compares the reports this gate's test rows wrote with main's baseline, the
 * `coverage-summary` artifact CI's own drop check reads (docs/coverage.md § In CI), and only ever warns.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { RepoEntry } from "./config.js";
import { findCoverageReports, floorSecond } from "./coverage.js";
import type { Deps } from "./pr_deps.js";

// The tests are done by now: a GitHub that stops answering must not hold a finished gate for run's 30 minutes.
const GH_LIMIT_MS = 60_000;

interface Baseline {
  commit: string;
  /** Each package's lines %. */
  lines: Map<string, number>;
}

/** The newest merge-queue run of *workflow* whose commit *dir*'s branch holds, or why there is none. */
async function baselineRun(dir: string, mergeBase: string, workflow: string, deps: Deps) {
  const query = "event=merge_group&status=success&per_page=100";
  const url = `repos/{owner}/{repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?${query}`;
  const listed = await deps.run("gh", ["api", url], dir, undefined, GH_LIMIT_MS);
  if (listed.code) throw new Error(listed.stderr.trim() || `gh exited ${listed.code}`);
  const runs: Array<{ id: number; head_sha: string }> = JSON.parse(listed.stdout).workflow_runs;
  // A newer main commit's run holds coverage this branch doesn't have, which would read as a drop (SW-1716).
  const held = await deps.run("git", ["-C", dir, "rev-list", "--max-count=100", mergeBase]);
  for (const sha of held.stdout.split("\n").filter(Boolean)) {
    const run = runs.find((r) => r.head_sha === sha);
    if (run) return { id: String(run.id), commit: sha };
  }
  throw new Error(`no successful merge-queue run of ${workflow} for a commit this branch holds`);
}

async function readBaseline(
  dir: string,
  mergeBase: string,
  workflow: string,
  deps: Deps,
): Promise<Baseline> {
  const { id, commit } = await baselineRun(dir, mergeBase, workflow, deps);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gate-coverage-"));
  try {
    const args = ["run", "download", id, "-n", "coverage-summary", "-D", tmp];
    const got = await deps.run("gh", args, dir, undefined, GH_LIMIT_MS);
    if (got.code) throw new Error(got.stderr.trim() || `gh exited ${got.code}`);
    const { packages } = JSON.parse(fs.readFileSync(path.join(tmp, "summary.json"), "utf8"));
    const lines = new Map<string, number>();
    for (const [name, pkg] of Object.entries<{ lines?: unknown } | null>(packages))
      if (typeof pkg?.lines === "number") lines.set(name, pkg.lines);
    return { commit, lines };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** The row's detail, or null when no report was written since *sinceMs*. Never throws: no baseline is a detail too. */
export async function coverageDetail(
  dir: string,
  mergeBase: string,
  check: NonNullable<RepoEntry["coverage_check"]>,
  sinceMs: number,
  deps: Deps,
): Promise<string | null> {
  const fresh = findCoverageReports(dir).filter((r) => r.mtimeMs >= floorSecond(sinceMs));
  if (!fresh.length) return null;
  let base: Baseline;
  try {
    base = await readBaseline(dir, mergeBase, check.workflow, deps);
  } catch (e) {
    return `not compared, no baseline: ${(e as Error).message}`;
  }
  const limit = check.max_drop;
  const drops = fresh.flatMap(({ pkg }) => {
    const was = base.lines.get(pkg.name);
    // Rounded as scripts/coverage-summary.mjs does, so a drop of exactly the limit passes here and in CI.
    const drop = was === undefined ? 0 : Math.round((was - pkg.lines) * 100) / 100;
    return drop > limit
      ? [`${pkg.name} lines ${pkg.lines} % (was ${was} %, -${drop} points, limit ${limit})`]
      : [];
  });
  const against = `against main's ${base.commit.slice(0, 8)}`;
  return drops.length
    ? `warning: ${drops.join("; ")} ${against}`
    : `no package's lines % dropped more than the limit of ${limit} ${against}`;
}
