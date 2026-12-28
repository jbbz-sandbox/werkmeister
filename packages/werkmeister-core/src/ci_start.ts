/**
 * Finds a PR head GitHub never started CI on: it can drop a push's event, and the PR then sits
 * blocked with an empty check list (SW-1420). Its own file so pr_lifecycle.ts only calls it.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import YAML from "yaml";

import type { PrView } from "./pr_lifecycle.js";
import type { PrFile, Run } from "./pr_state.js";

/** A run normally appears within seconds of the push. */
const CI_START_MS = 5 * 60_000;

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);

/** Whether *trigger*, a workflow's `on.pull_request` value, runs on every PR to *base*. */
function runsOnEveryPr(trigger: unknown, base: string): boolean {
  if (trigger === null || typeof trigger !== "object") return true;
  const t = trigger as Record<string, unknown>;
  // A filtered workflow may rightly not have run.
  if (["paths", "paths-ignore", "branches-ignore"].some((k) => k in t)) return false;
  if ("types" in t && !["opened", "synchronize"].every((k) => listOf(t["types"]).includes(k)))
    return false;
  // shortcut: a glob other than * or ** reads as no match; match globs when a repo's base needs one.
  return (
    !("branches" in t) || listOf(t["branches"]).some((b) => [base, "*", "**"].includes(String(b)))
  );
}

/** Whether a workflow in *dir* runs on every PR to *base*, so a head without a run is a fault. */
export function ciExpected(dir: string, base: string): boolean {
  const folder = path.join(dir, ".github", "workflows");
  let names: string[];
  try {
    names = fs.readdirSync(folder).filter((n) => /\.ya?ml$/.test(n));
  } catch {
    return false;
  }
  return names.some((n) => {
    let on: unknown;
    try {
      on = YAML.parse(fs.readFileSync(path.join(folder, n), "utf8"))?.on;
    } catch {
      return false;
    }
    return ["pull_request", "pull_request_target"].some((event) =>
      typeof on === "object" && on !== null && !Array.isArray(on)
        ? event in on && runsOnEveryPr((on as Record<string, unknown>)[event], base)
        : listOf(on).includes(event),
    );
  });
}

/**
 * The open PR's head and its minutes without CI, once that is 5 or more; null when CI started, isn't
 * expected or still has time; a string when GitHub couldn't be read.
 */
export async function ciNeverStarted(
  dir: string,
  f: PrFile,
  view: PrView,
  run: Run,
): Promise<{ head: string; minutes: number } | string | null> {
  const head = view.headRefOid ?? "";
  const opened = Date.parse(view.createdAt ?? "") || 0;
  // GitHub runs no pull_request workflow on a PR that conflicts; the conflict wake covers that one.
  if (!head || view.statusCheckRollup?.length || view.mergeable !== "MERGEABLE") return null;
  if (Date.now() - opened > CI_START_MS) return null;
  if (!ciExpected(dir, view.baseRefName ?? String(f.fm["base"] ?? "main"))) return null;
  const repo = String(f.fm["repo"] ?? "");
  // Runs, not check suites: installed apps leave an empty queued suite on a head Actions never saw.
  const runs = await run("gh", [
    ...["run", "list", "--repo", repo, "--commit", head],
    ...["--json", "databaseId", "-L", "1"],
  ]);
  if (runs.code !== 0) return `workflow runs unread — ${runs.stderr.trim()}`;
  if (JSON.parse(runs.stdout || "[]").length) return null;
  // The commit's own date can be days before its push.
  const ref = encodeURIComponent(`refs/heads/${String(f.fm["branch"] ?? "")}`);
  const activity = await run("gh", ["api", `repos/${repo}/activity?ref=${ref}&per_page=100`]);
  if (activity.code !== 0) return `push time unread — ${activity.stderr.trim()}`;
  const push = (
    JSON.parse(activity.stdout || "[]") as Array<{ after?: string; timestamp?: string }>
  ).find((a) => a.after === head);
  const pushed = Date.parse(push?.timestamp ?? "");
  if (Number.isNaN(pushed)) return `push time unread — GitHub lists no push of ${head}`;
  // A branch pushed before its PR gets its pull_request run when the PR opens.
  const waited = Date.now() - Math.max(pushed, opened);
  return waited < CI_START_MS ? null : { head, minutes: Math.floor(waited / 60_000) };
}

/** The commands that give the PR a new head; amending changes only the commit's date, so its SHA. */
export const startCiCommands = (wt: string, base: string) => ({
  fetch: `git -C ${wt} fetch origin ${base}`,
  rebase: `werkmeister pr rebase ${path.basename(wt)}`,
  amend: `git -C ${wt} commit --amend --no-edit`,
  push: `werkmeister pr push ${path.basename(wt)}`,
});

// SW-1486 test PR, never merged.
