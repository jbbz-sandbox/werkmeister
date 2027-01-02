/**
 * `werkmeister pr status`: reads each open or merged PR from GitHub, writes what changed into its
 * PR file, and logs its CI results and steps.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { ciNeverStarted, startCiCommands } from "./ci_start.js";
import { refuseAppToken } from "./github_app.js";
import { issueRefsOf } from "./issue_tracker.js";
import { gateRunning } from "./lifecycle.js";
import { currentLogger } from "./logger.js";
import { queuePositions } from "./merge_queue.js";
import { metricsPath, recordEvent, runTag } from "./metrics.js";
import {
  FAILED_RUN,
  FAILED_STATUS,
  PENDING_STATUS,
  PR_LOCK_BUSY,
  type PrView,
  prEventBase,
  recordPrEvent,
  touchesFragment,
  withPrLock,
} from "./pr_common.js";
import { type Deps, defaultDeps } from "./pr_deps.js";
import {
  moveIssueForPrs,
  notShippedWhy,
  recordReleaseQueue,
  releasePackages,
  shipsNothing,
  syncRegistryOnMerge,
} from "./pr_ship.js";
import {
  isCommitName,
  type PrFile,
  readPrFiles,
  reason,
  statusOf,
  writePrFields,
} from "./pr_state.js";
import { threadLines } from "./pr_threads.js";
import { prTimeline } from "./pr_timeline.js";
import { workspaceSlice } from "./run_history.js";
import { repoDir, repoRel } from "./workspace_layout.js";
import { loadConfigFile } from "./workspace_prompts.js";

/**
 * Checks each pull request a workspace has opened and records what changed: the
 * same pass `werkmeister pr status` makes. Runs in-process and calls `gh` for
 * each open PR, and `git` to find the release tag of a merged one. It has side
 * effects: it rewrites the workspace's PR files (merged, shipped, closed, changes
 * requested), moves the issue in its tracker, stops the workspace's containers
 * once a PR has merged, and commits and pushes the record when anything changed.
 *
 * @param ws - The workspace folder's absolute path, e.g. from {@link resolveWorkspaceDir}.
 * @param deps - The services it uses; leave it at its default.
 * @param opts - `gh: false` skips the `gh` lookups and only re-checks merged PRs for a release.
 * @returns `lines`, one status line per PR then any issue move or commit;
 * `changed`, true when a PR file was rewritten; and `views`, the `gh pr view`
 * data of each PR still open, keyed by PR file path.
 *
 * @example
 * ```ts
 * import { refreshPrStatus, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const ws = await resolveWorkspaceDir("my-workspace");
 * const { lines, changed } = await refreshPrStatus(ws);
 * console.log(lines.join("\n"), changed ? "(recorded)" : "");
 * ```
 */
export async function refreshPrStatus(
  ws: string,
  deps: Deps = defaultDeps(),
  // `gh: false` is check-in's sweep (SW-65): open → merged stays with `gh` in `pr status`.
  opts: { gh?: boolean; threads?: boolean } = {},
): Promise<{
  /** One status line per PR, then any issue move and record commit. */
  lines: string[];
  /** True when a PR file was rewritten. */
  changed: boolean;
  /** `gh pr view` of each PR still open, keyed by PR file path. */
  views: Map<string, PrView>;
}> {
  // SW-1051: the pass reads each PR file, then writes it, its events and the issue move; two at once would do all of it twice.
  const done = await withPrLock(ws, deps, () => refreshPrStatusLocked(ws, deps, opts));
  return done ?? { lines: [PR_LOCK_BUSY], changed: false, views: new Map() };
}

async function refreshPrStatusLocked(
  ws: string,
  deps: Deps,
  opts: { gh?: boolean; threads?: boolean },
): Promise<{ lines: string[]; changed: boolean; views: Map<string, PrView> }> {
  const lines: string[] = [];
  const changed: string[] = [];
  const views = new Map<string, PrView>();
  // What this pass saw, by PR URL; it picks at most one issue move after the loop.
  const seen = {
    shipped: [] as PrFile[],
    merged: [] as string[],
    closed: [] as string[],
    changesRequested: [] as string[],
    reReview: [] as string[],
  };
  for (const f of readPrFiles(ws)) {
    const before = statusOf(f);
    const reviewBefore = f.fm["review"];
    const registryBefore = f.fm["registry_sync"];
    let notShipped = "";
    let partial = "";
    let queued = "";
    if (opts.gh !== false && before === "open" && f.fm["url"]) {
      const viewArgs = [
        "pr",
        "view",
        String(f.fm["url"]),
        "--json",
        "state,mergeCommit,reviewDecision,latestReviews,number,headRefOid,baseRefName,mergeable,statusCheckRollup,reviews,comments,files,createdAt,mergedAt",
      ];
      // SW-584: read as the GitHub App when it's set up, off the person's rate limit; any refusal reruns as the person.
      let token = await deps.ghToken?.(String(f.fm["repo"] ?? ""));
      let v = token
        ? await deps.run("gh", viewArgs, undefined, { GH_TOKEN: token })
        : await deps.run("gh", viewArgs);
      if (token && v.code !== 0) {
        currentLogger().warn(
          `${f.stem}: gh pr view as the GitHub App failed (${v.stderr.trim()}); retrying as gh's own login`,
        );
        refuseAppToken(String(f.fm["repo"] ?? ""));
        token = null;
        v = await deps.run("gh", viewArgs);
      }
      if (v.code !== 0) {
        lines.push(`${f.stem}: gh pr view failed — ${v.stderr.trim()}`);
        continue;
      }
      const view = JSON.parse(v.stdout) as PrView;
      if (view.state === "OPEN") {
        views.set(f.path, view);
        recordCiResult(ws, String(f.fm["url"]), view);
      }
      await recordPrSteps(ws, f, deps, token);
      const fixing = reason(f.fm["fixing"]);
      if (view.state === "OPEN" && fixing)
        lines.push(
          `${f.stem}: put on hold by pr hold: ${fixing} (lift it: werkmeister pr hold ${f.stem} --done)`,
        );
      const ahead =
        view.state === "OPEN" ? await aheadOfPr(repoDir(ws, f.dir), f, view.headRefOid, deps) : 0;
      if (ahead)
        lines.push(
          `${f.stem}: warning: ${f.fm["branch"]} has ${ahead} local commits PR head ${view.headRefOid?.slice(0, 7)} lacks; push them before it merges: git -C ${repoRel(ws, f.dir)} push --force-with-lease=${f.fm["branch"]}:${view.headRefOid} origin ${f.fm["branch"]}`,
        );
      if (opts.threads && view.state === "OPEN") {
        lines.push(...(await threadLines(f, deps)));
        const [place] = (await queuePositions([String(f.fm["url"])], deps.run)).values();
        if (place) queued = `, queued (#${place})`;
      }
      const noCi =
        view.state === "OPEN" ? await ciNeverStarted(repoDir(ws, f.dir), f, view, deps.run) : null;
      if (typeof noCi === "string") lines.push(`${f.stem}: ${noCi}`);
      else if (noCi) {
        const c = startCiCommands(repoRel(ws, f.dir), view.baseRefName ?? "main");
        lines.push(
          `${f.stem}: CI never started on ${noCi.head} (${noCi.minutes} min after the push, no workflow run). Push a new head: ${c.fetch}, then ${c.rebase} (or, if there is nothing to rebase, ${c.amend}), then ${c.push}`,
        );
      }
      // reviewDecision stays empty on a repo that requires no review; latestReviews still says it.
      const changesRequested =
        view.reviewDecision === "CHANGES_REQUESTED" ||
        (view.latestReviews ?? []).some((r) => r.state === "CHANGES_REQUESTED");
      const url = String(f.fm["url"]);
      if (view.state === "MERGED") {
        const pkgs = await releasePackages(repoDir(ws, f.dir), deps.repos[f.dir] ?? {}, view, deps);
        writePrFields(f, {
          status: "merged",
          merge_sha: view.mergeCommit?.oid ?? "",
          ...(view.headRefOid ? { head_sha: view.headRefOid } : {}),
          ...(touchesFragment(view) ? { registry_sync: "pending" } : {}),
          ...(shipsNothing(f, deps.repos[f.dir] ?? {}, view) ? { release: "none" } : {}),
          ...(pkgs ? { release_packages: pkgs } : {}),
        });
        recordPrEvent(ws, "pr.merged", url, view.mergedAt);
        seen.merged.push(url);
      } else if (view.state === "CLOSED") {
        writePrFields(f, {
          status: "closed",
          reason: reason(f.fm["reason"]) || "closed on GitHub",
        });
        seen.closed.push(url);
      } else if (changesRequested) {
        // `review` records the decision already acted on, so the move fires once per change.
        if (reviewBefore !== "changes_requested") {
          writePrFields(f, { review: "changes_requested" });
          seen.changesRequested.push(url);
        }
      } else if (reviewBefore === "changes_requested") {
        writePrFields(f, { review: undefined });
        seen.reReview.push(url);
      }
    }
    lines.push(...(await syncRegistryOnMerge(ws, f, deps)));
    if (statusOf(f) === "merged") {
      const repo = deps.repos[f.dir] ?? {};
      const dir = repoDir(ws, f.dir);
      const head = String(f.fm["head_sha"] ?? "");
      const unsent = await aheadOfPr(dir, f, head, deps);
      // skip_release only skips the gate's release check; a ship: tag repo still ships with its tag (#145).
      // release: none is the gate's finding that nothing needed a release (SW-193).
      if (unsent) {
        notShipped = `${f.fm["branch"]} has ${unsent} local commits the merged PR never got (its head ${head.slice(0, 7)}); carry them in a follow-up: werkmeister pr new ${f.dir} --slug <slug>, then cherry-pick them`;
      } else if (repo["ship"] !== "tag" || f.fm["release"] === "none") {
        writePrFields(f, { status: "shipped" });
      } else {
        await deps.run("git", ["-C", dir, "fetch", "-q", "--tags", "origin"]);
        const tags = await deps.run("git", [
          "-C",
          dir,
          "tag",
          "--contains",
          String(f.fm["merge_sha"]),
          "--list",
          String(repo["release_tag"]),
          "--sort=creatordate",
        ]);
        const tag =
          tags.code === 0
            ? tags.stdout
                .split("\n")
                .map((t) => t.trim())
                .find(Boolean)
            : undefined;
        // SW-712: a changesets monorepo release (<pkg>@* tags) can tag one package and fail another.
        // A single-package repo tags v* only, so it has no per-package tag to wait for.
        const missing: string[] = [];
        if (tag && String(repo["release_tag"]).includes("@"))
          for (const p of String(f.fm["release_packages"] ?? "").split(",")) {
            const pkg = p.trim();
            if (!pkg) continue;
            const sha = String(f.fm["merge_sha"]);
            const t = await deps.run("git", [
              "-C",
              dir,
              "tag",
              "--contains",
              sha,
              "--list",
              `${pkg}@*`,
            ]);
            if (t.code !== 0 || !t.stdout.trim()) missing.push(pkg);
          }
        if (tag && missing.length) partial = `partially released: ${missing.join(", ")} missing`;
        else if (tag) {
          writePrFields(f, { status: "shipped", release: tag });
          const date = await deps.run("git", [
            "-C",
            dir,
            "for-each-ref",
            "--format=%(creatordate:iso-strict)",
            `refs/tags/${tag}`,
          ]);
          recordPrEvent(ws, "release", String(f.fm["url"] ?? ""), date.stdout.trim(), tag);
          await recordReleaseQueue(ws, f, tag, deps);
        } else notShipped = await notShippedWhy(dir, f, String(repo["release_tag"]), deps);
      }
    }
    const after = statusOf(f);
    if (after === "shipped" && before !== "shipped") seen.shipped.push(f);
    if (
      after !== before ||
      f.fm["review"] !== reviewBefore ||
      f.fm["registry_sync"] !== registryBefore
    )
      changed.push(path.relative(ws, f.path));
    lines.push(
      `${f.stem}: ${after}${queued}${f.fm["release"] ? ` (${f.fm["release"]})` : ""}${f.fm["url"] ? ` ${f.fm["url"]}` : ""}`,
    );
    if (notShipped) lines.push(`${f.stem}: not shipped yet: ${notShipped}`);
    if (partial) lines.push(`${f.stem}: ${partial}`);
  }
  const moved = await moveIssueForPrs(ws, seen, deps);
  if (moved) lines.push(`issue ${moved}`);
  if (seen.merged.length || seen.shipped.length)
    // SW-1795: what the gate leaves up, the idle reaper stops.
    lines.push(
      gateRunning(ws)
        ? "containers left up: a gate is running in this workspace"
        : await deps.stop(ws, "a PR status check that found the PR merged or shipped"),
    );
  if (changed.length)
    lines.push((await deps.commitRecord(ws, "chore: record PR status", changed)).message);
  return { lines, changed: changed.length > 0, views };
}

/**
 * `ci.result` for *pr*'s head, from the first status pass (`pr status`, each `pr watch` poll) that finds
 * every check finished (SW-1172); once per head, so a new push is a new result. Its time is the last check's end.
 */
function recordCiResult(ws: string, pr: string, view: PrView): void {
  const checks = view.statusCheckRollup ?? [];
  const commit = view.headRefOid ?? "";
  const pending = (c: (typeof checks)[number]) =>
    c.__typename === "StatusContext" ? PENDING_STATUS.has(c.state ?? "") : !c.conclusion;
  if (!commit || !checks.length || checks.some(pending)) return;
  const times = (k: "startedAt" | "completedAt") =>
    checks.map((c) => Date.parse(c[k] ?? "")).filter((t) => !Number.isNaN(t));
  const [starts, ends] = [times("startedAt"), times("completedAt")];
  const end = ends.length ? Math.max(...ends) : Date.now();
  // The line is logged at the last check's end, so with one only that month file can hold it (SW-1189): every poll, not the whole log.
  // shortcut: a job re-run on the same head that ends in the next month logs a second ci.result; read the prior month too if that shows in reports.
  let lines: string[];
  try {
    lines = ends.length
      ? fs.readFileSync(metricsPath(new Date(end).toISOString()), "utf8").split("\n")
      : workspaceSlice(ws);
  } catch {
    lines = [];
  }
  const logged = lines.some((l) => {
    try {
      const e = JSON.parse(l);
      return (
        e.event === "ci.result" &&
        e.workspace === path.basename(ws) &&
        e.pr === pr &&
        e.commit === commit
      );
    } catch {
      return false;
    }
  });
  if (logged) return;
  const failed = checks.some((c) =>
    c.__typename === "StatusContext"
      ? FAILED_STATUS.has(c.state ?? "")
      : FAILED_RUN.has(c.conclusion ?? ""),
  );
  const ticket = issueRefsOf(loadConfigFile(ws, null))[0];
  recordEvent(
    {
      event: "ci.result",
      workspace: path.basename(ws),
      ...(ticket && { ticket }),
      pr,
      commit,
      result: failed ? "error" : "ok",
      // "From the push": GitHub gives no push time, so the first check's start stands in for it.
      ...(starts.length && ends.length
        ? { duration_ms: Math.max(0, end - Math.min(...starts)) }
        : {}),
      ...runTag(ws),
    },
    new Date(end).toISOString(),
  );
  // SW-1221: each Actions job of the head, under the same once-per-head guard; the rollup holds the same times as `gh run view --json jobs`.
  for (const c of checks) {
    const run = /\/actions\/runs\/(\d+)\//.exec(c.detailsUrl ?? "")?.[1];
    const [start, stop] = [Date.parse(c.startedAt ?? ""), Date.parse(c.completedAt ?? "")];
    if (c.__typename !== "CheckRun" || !run || Number.isNaN(start) || Number.isNaN(stop)) continue;
    recordEvent(
      {
        event: "ci.job",
        workspace: path.basename(ws),
        run,
        job: c.name ?? "",
        // A skipped job can end before it starts.
        duration_ms: Math.max(0, stop - start),
        result: FAILED_RUN.has(c.conclusion ?? "") ? "error" : "ok",
        ...runTag(ws),
      },
      new Date(stop).toISOString(),
    );
  }
}

/**
 * SW-1211: logs each step of *f*'s PR that the log doesn't hold yet, at GitHub's times. A failed read is
 * logged and costs only the metric: the next pass, or `metrics rebuild` after the merge, reads it again.
 */
async function recordPrSteps(
  ws: string,
  f: PrFile,
  deps: Deps,
  token: string | null | undefined,
): Promise<void> {
  const url = String(f.fm["url"]);
  try {
    const { steps } = await prTimeline(url, String(f.fm["repo"] ?? ""), deps.run, token);
    // A line is in its own time's month file, so a poll reads those alone, not the whole log (SW-1189).
    const logs = new Map<string, string>();
    for (const { at, ...step } of steps) {
      const file = metricsPath(at);
      if (!logs.has(file)) logs.set(file, fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
      if (logs.get(file)?.includes(`"id":${JSON.stringify(step.id)}`)) continue;
      recordEvent({ ...step, ...prEventBase(ws, url) }, at);
    }
  } catch (e) {
    currentLogger().warn(`${f.stem}: could not log the PR's steps: ${(e as Error).message}`);
  }
}

/**
 * SW-943: commits on the worktree's branch that the PR head lacks, counted only while the worktree
 * is on the PR's branch (a `pr new` follow-up branch carries them instead). 0 when unknown.
 */
export async function aheadOfPr(
  dir: string,
  f: PrFile,
  head: string | undefined,
  deps: Deps,
): Promise<number> {
  const branch = String(f.fm["branch"] ?? "");
  // The PR file names *head*, and git would read `--…` as an option.
  if (!head || !isCommitName(head) || !branch) return 0;
  const on = await deps.run("git", ["-C", dir, "symbolic-ref", "--short", "HEAD"]);
  if (on.code !== 0 || on.stdout.trim() !== branch) return 0;
  // Not the base's own commits: a `git pull origin main` after merge is no unpushed fixup.
  const base = `origin/${String(f.fm["base"] ?? "main")}`;
  const n = await deps.run("git", [
    "-C",
    dir,
    "rev-list",
    "--count",
    "--no-merges",
    `${head}..HEAD`,
    `^${base}`,
  ]);
  return n.code === 0 ? Number(n.stdout.trim()) || 0 : 0;
}
