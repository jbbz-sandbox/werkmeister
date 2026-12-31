/**
 * The check-in triage (SW-65): which workspaces need the person, from the status sweep and PR state.
 * Split from sandbox.ts because it needs pr_lifecycle.shipMerged, and sandbox.ts must not import
 * pr_lifecycle.ts, which imports it (SW-411).
 */
import fs from "node:fs/promises";
import path from "node:path";

import { queuePositions } from "./merge_queue.js";
import { type Deps, defaultDeps, shipMerged } from "./pr_lifecycle.js";
import {
  type Lifecycle,
  lifecycleOf,
  listPrFiles,
  type PrFile,
  reason,
  statusOf,
} from "./pr_state.js";
import {
  type CiStatus,
  ciOf,
  getWorkspaceStatuses,
  listWorkspaces,
  proposedGates,
  resolveSessionSource,
  type WorkspaceEntry,
  type WorkspaceStatus,
} from "./sandbox.js";
import { standardsEditBlocker } from "./standards_pr.js";
import { runCapture } from "./tool_bins.js";
import type { NeedItem, WorkspaceState } from "./workspace_state.js";
import { listRepoWorktrees } from "./worktrees.js";

// What a check-in courier can carry to the person and back; PR and lifecycle items need the person themselves.
const COURIER_KINDS = new Set<NeedItem["kind"]>([
  "question",
  "permission",
  "plan",
  "gate",
  // SW-1458: a review thread `pr thread --ask` left open; the courier relays the answer back.
  "review-question",
]);
const BUSY_ACTIVITY = new Set(["testing", "tool", "subagent", "thinking"]);
// Not only the agent word: it reads Needs you whenever the list has an item, even mid-turn (SW-487).
const working = (r: CheckInRow) =>
  r.workspaceState?.agent.id === "working" ||
  BUSY_ACTIVITY.has(r.workspaceState?.activity.id ?? "");

/**
 * One workspace in a check-in sweep: the facts that decide whether a courier goes to it.
 *
 * @example
 * ```ts
 * import { type CheckInRow, checkInTriage } from "werkmeister-core/sdk";
 *
 * const { workspaces } = await checkInTriage();
 * const gated: CheckInRow[] = workspaces.filter((w) => w.gates.length > 0);
 * for (const w of gated) console.log(w.name, w.issueId, w.gates.join(", "));
 * ```
 */
export interface CheckInRow {
  /** The workspace folder name. */
  name: string;
  /** The workspace's issue key; null when it has none. */
  issueId: string | null;
  /** The workspace's labels, e.g. `focus` or `skip`. */
  labels: string[];
  /** The workspace's container state, as {@link WorkspaceStatus} `state` reads it. */
  containers: WorkspaceStatus["state"];
  /** The turn state of a `claude-send` turn this server runs. */
  claude: WorkspaceStatus["claude"];
  /** `stages/<stage>/output/*.md` files (relative to the workspace) with a line starting `status: proposed`, or a `pr-*.md` at `status: draft`. */
  gates: string[];
  /** mtime (ISO) of the newest session transcript, or null when there is none. */
  updatedAt: string | null;
  /** The transcript moved since the previous check-in. Always false on a first run. */
  changed: boolean;
  /** {@link lifecycleOf}'s state, read after the sweep ships merged PRs. */
  lifecycle: Lifecycle;
  // SW-70.
  /** Held by Pause: never a candidate or ready to close, whatever its agent state. */
  paused: boolean;
  /** One per PR file; `repo` is its worktree dir, `release` the tag that shipped it. */
  prs: Array<{
    /** The PR file's worktree dir. */
    repo: string;
    /** The PR's URL; null before it is opened. */
    url: string | null;
    /** The PR file's `status`, e.g. `draft` or `open`. */
    status: string;
    /** The release tag that shipped it; null until one has. */
    release: string | null;
    // SW-1507.
    /** Its place in GitHub's merge queue; absent when it is in none. */
    queuePosition?: number;
  }>;
  // SW-487.
  /** The status sweep's state model, read before merged PRs were shipped. */
  workspaceState: WorkspaceState | null;
}

/**
 * What {@link checkInTriage} found: the workspaces worth looking at, which of
 * them are waiting on a person, and which are ready to close.
 *
 * @example
 * ```ts
 * import { checkInTriage, type CheckInTriage } from "werkmeister-core/sdk";
 *
 * const triage: CheckInTriage = await checkInTriage();
 * for (const name of triage.candidates) console.log(`look at ${name}`);
 * if (triage.readyToClose.length) console.log(`ready to close: ${triage.readyToClose.join(", ")}`);
 * ```
 */
export interface CheckInTriage {
  /** The workspaces root folder, where the `.check-in-last` marker file lives. */
  root: string;
  /** When the previous check-in ran (ISO); null on a first run. */
  since: string | null;
  /**
   * The workspaces the label filter kept (never those labelled `skip`, and only those
   * labelled `focus` when any are). Each row has the workspace's `name`, `issueId`,
   * `labels`, container state, agent session state, `gates` (stage outputs waiting
   * for approval), `changed` (its transcript moved since `since`), `lifecycle`,
   * `paused` and `prs`.
   */
  workspaces: CheckInRow[];
  /** Names the label filter dropped. */
  dropped: string[];
  /**
   * Names that need a person: an output waiting for approval, or a transcript that
   * changed since the last check-in (on a first run: the agent spoke last). Never one
   * whose headless turn is still running.
   */
  candidates: string[];
  /** Workspaces shipped or abandoned with no agent turn working: ask whether to close them out. */
  readyToClose: string[];
  /**
   * Wave-end release: null until the wave (the `focus` workspaces) has ended —
   * every one merged, shipped, abandoned or closed out, and at least one merged PR not yet
   * in a release tag. Then one entry per GitHub repo holding such a PR, with its open
   * Changesets version PR (head `changeset-release/main`). Nothing here merges it.
   */
  release: Array<{
    /** `owner/name`, from the PR files' `repo:`. */
    repo: string;
    /** URLs of the wave's merged PRs that no release tag contains yet. */
    waiting: string[];
    /** The open version PR; null when there is none or `gh` failed (`error`). */
    versionPr: {
      /** The version PR's number. */
      number: number;
      /** The version PR's URL. */
      url: string;
      /** The version PR's title. */
      title: string;
      /** The CI verdict (`ciOf`) on its `statusCheckRollup`. */
      ci: CiStatus["ci"];
      /** Checks that failed. */
      failingChecks: number;
      /** Its body's changeset lines (`- <hash>: <summary>`), as written. */
      changesets: string[];
      /** `waiting` URLs whose `merge_sha` short hash starts no changeset line. */
      unlisted: string[];
    } | null;
    /** The `gh pr list` error line, or null. */
    error: string | null;
  }> | null;
}

const WAVE_ENDED = new Set<Lifecycle>(["merged", "shipped", "abandoned", "closed-out"]);

/**
 * Is a wave still running (SW-1293)? Yes while any `focus` workspace has not merged, shipped,
 * been abandoned or closed out: the rule {@link checkInTriage} uses for a wave's release.
 */
export async function waveRunning(): Promise<boolean> {
  const { workspaces } = await listWorkspaces();
  return workspaces.some((w) => w.labels.includes("focus") && !WAVE_ENDED.has(w.lifecycle));
}

/** NaN for a PR file with no PR yet, so no comparison with it holds. */
const prNumber = (f: PrFile) => Number(/\/pull\/(\d+)/.exec(String(f.fm["url"] ?? ""))?.[1]);

/**
 * *ws*'s state when its run is finished, so its open session uses no launcher slot, else null: it was abandoned or
 * closed out, or every PR it needs is merged (SW-1623) or open and not a draft (SW-1651).
 */
export async function slotFreedBy(ws: string): Promise<Lifecycle | null> {
  const { state } = lifecycleOf(ws);
  if (state === "abandoned" || state === "closed-out") return state;
  if (state !== "pr-open" && !WAVE_ENDED.has(state)) return null;
  const files = listPrFiles(ws);
  // A higher-numbered PR for the same worktree carries the work on from *f*; its own file is checked below too.
  const replaced = (f: PrFile) => files.some((g) => g.dir === f.dir && prNumber(g) > prNumber(f));
  const done = files.every((f) => {
    const status = statusOf(f);
    // `pr adopt --no-pr` writes `closed` with no url: that repo needs no PR. Any other closed one was not merged.
    if (status === "closed") return (Boolean(f.fm["adopted"]) && !f.fm["url"]) || replaced(f);
    // `pr open` opens a PR with any `hold:` value, quoted or not, as a GitHub draft (SW-461).
    // `fixing:` is `pr hold`'s draft: the session is still working on it (SW-1726).
    if (status === "open") return !String(f.fm["hold"] ?? "").trim() && !reason(f.fm["fixing"]);
    return ["merged", "shipped", "abandoned"].includes(status);
  });
  // An unpublished standards edit is a PR still to open, with no PR file. Once published, draft or not, it isn't tracked.
  if (!done || standardsEditBlocker(ws)) return null;
  // A repo with no PR file may still have a PR to open. Don't ask git: the launcher runs this on the host, and the
  // workspace can write git config that runs commands. `pr adopt --no-pr` says a repo needs no PR.
  const hasFile = (repo: string) => files.some((f) => f.dir === repo);
  if (state === "pr-open" && !(await listRepoWorktrees(ws)).every((w) => hasFile(w.repo)))
    return null;
  return state;
}

/** {@link CheckInTriage.release} for the kept rows and their workspace *dirs*. */
async function waveRelease(
  rows: CheckInRow[],
  dirs: string[],
  focus: boolean,
  deps?: Deps,
): Promise<CheckInTriage["release"]> {
  if (!focus || !rows.every((r) => WAVE_ENDED.has(r.lifecycle))) return null;
  if (!rows.some((r) => r.lifecycle === "merged")) return null;
  const byRepo = new Map<string, Array<{ url: string; sha: string }>>();
  for (const dir of dirs)
    for (const f of listPrFiles(dir)) {
      if (String(f.fm["status"] ?? "").trim() !== "merged" || !f.fm["repo"]) continue;
      const repo = String(f.fm["repo"]);
      byRepo.set(repo, [
        ...(byRepo.get(repo) ?? []),
        { url: String(f.fm["url"] ?? ""), sha: String(f.fm["merge_sha"] ?? "") },
      ]);
    }
  const run = (deps ?? defaultDeps()).run;
  return Promise.all(
    [...byRepo].map(async ([repo, prs]) => {
      const waiting = prs.map((p) => p.url);
      const r = await run("gh", [
        "pr",
        "list",
        "--repo",
        repo,
        "--head",
        "changeset-release/main",
        "--state",
        "open",
        "--json",
        "number,url,title,body,statusCheckRollup",
      ]);
      if (r.code !== 0)
        return {
          repo,
          waiting,
          versionPr: null,
          error: r.stderr.trim().split("\n")[0] || "gh failed",
        };
      let pr: Record<string, unknown> | undefined;
      try {
        pr = (JSON.parse(r.stdout || "[]") as Array<Record<string, unknown>>)[0];
      } catch {
        return { repo, waiting, versionPr: null, error: "gh pr list printed no JSON" };
      }
      if (!pr) return { repo, waiting, versionPr: null, error: null };
      const changesets = String(pr["body"] ?? "")
        .split("\n")
        .filter((l) => /^- [0-9a-f]{7,40}: /.test(l));
      const listed = (sha: string) =>
        !!sha && changesets.some((l) => l.startsWith(`- ${sha.slice(0, 7)}`));
      return {
        repo,
        waiting,
        versionPr: {
          number: Number(pr["number"]),
          url: String(pr["url"]),
          title: String(pr["title"] ?? ""),
          ...ciOf(pr["statusCheckRollup"]),
          changesets,
          unlisted: prs.filter((p) => !listed(p.sha)).map((p) => p.url),
        },
        error: null,
      };
    }),
  );
}

/** *rows* with `queuePosition` on the open PRs: the sweep's one `gh` call, for all of them. */
async function withQueuePlaces(rows: CheckInRow[], deps?: Deps): Promise<CheckInRow[]> {
  const open = rows.flatMap((r) => r.prs).filter((p) => p.status === "open" && p.url);
  const urls = open.map((p) => p.url as string);
  const places = await queuePositions(urls, deps?.run ?? runCapture);
  for (const p of open) p.queuePosition = places.get(p.url as string);
  return rows;
}

/**
 * Sweeps the workspaces to find the ones waiting on a person: each one's labels,
 * container and agent state, stage outputs waiting for approval, and whether its
 * transcript moved since the last check-in. Workspaces labelled `skip` are
 * dropped; when any are labelled `focus`, only those are kept. Runs in-process
 * and reads each workspace's files, docker and git.
 *
 * It writes as well as reads: first it marks merged PRs as shipped when a release
 * tag contains them, and at the end it records this sweep as the last check-in,
 * so the next call reports only what moved in between.
 *
 * @param deps - Replaces the commands and network calls it makes, for tests. Leave unset.
 * @returns The {@link CheckInTriage}.
 * @throws {@link WorkspaceError} when the workspaces root can't be read.
 *
 * @example
 * ```ts
 * import { checkInTriage } from "werkmeister-core/sdk";
 *
 * const { since, candidates, workspaces } = await checkInTriage();
 * console.log(`since ${since ?? "never"}: ${candidates.length} of ${workspaces.length} need you`);
 * ```
 */
export async function checkInTriage(deps?: Deps): Promise<CheckInTriage> {
  // Taken before the sweep: a transcript written during it shows as changed next time.
  const now = new Date();
  const [{ root, workspaces }, { statuses }] = await Promise.all([
    listWorkspaces(),
    getWorkspaceStatuses(),
  ]);
  const mark = path.join(root, ".check-in-last");
  const sinceMs = await fs.stat(mark).then(
    // mtimeMs is fractional on filesystems with sub-ms stamps; `new Date()` below
    // truncates it, so a mark set to 889ms stored as 888.9 would read back as 888 (SW-37).
    (s) => Math.round(s.mtimeMs),
    () => null,
  );
  const focus = workspaces.some((w) => w.labels.includes("focus"));
  const keep = (w: WorkspaceEntry) =>
    !w.labels.includes("skip") && (!focus || w.labels.includes("focus"));
  const byName = new Map(statuses.map((s) => [s.name, s]));
  const kept = workspaces.filter(keep);
  await shipMerged(
    kept.map((w) => w.path),
    deps,
  );

  const rows = await Promise.all(
    kept.map(async (w): Promise<CheckInRow> => {
      const status = byName.get(w.name);
      const { updatedAt } = await resolveSessionSource(w.name).catch(() => ({ updatedAt: null }));
      // Not w.lifecycle: listWorkspaces read it before shipMerged ran.
      const life = lifecycleOf(w.path);
      return {
        name: w.name,
        issueId: w.issueId,
        labels: w.labels,
        containers: status?.state ?? "unknown",
        claude: status?.claude ?? { state: "idle" },
        gates: await proposedGates(w.path),
        updatedAt,
        changed: sinceMs !== null && updatedAt !== null && Date.parse(updatedAt) > sinceMs,
        lifecycle: life.state,
        paused: status?.paused != null,
        prs: life.prs.map((p) => ({
          repo: p.dir,
          url: p.url,
          status: p.status,
          release: p.release,
        })),
        workspaceState: status?.workspaceState ?? null,
      };
    }),
  );

  await fs.writeFile(mark, "", { flag: "a" });
  await fs.utimes(mark, now, now);
  const readyToClose = rows
    .filter(
      (r) => !r.paused && (r.lifecycle === "shipped" || r.lifecycle === "abandoned") && !working(r),
    )
    .map((r) => r.name);
  return {
    root,
    since: sinceMs === null ? null : new Date(sinceMs).toISOString(),
    workspaces: await withQueuePlaces(rows, deps),
    dropped: workspaces.filter((w) => !keep(w)).map((w) => w.name),
    candidates: rows
      .filter(
        (r) =>
          !r.paused &&
          !working(r) &&
          !readyToClose.includes(r.name) &&
          (r.workspaceState?.needs.some((n) => COURIER_KINDS.has(n.kind)) ||
            // The state decides whether a gate is handed over (SW-570); raw gates only without one.
            (!r.workspaceState && r.gates.length > 0) ||
            // Not needs-you: the agent word reads it for any item, crash loops and notices too (SW-559).
            (sinceMs === null ? r.workspaceState?.agent.id === "done" : r.changed)),
      )
      .map((r) => r.name),
    readyToClose,
    release: await waveRelease(
      rows,
      kept.map((w) => w.path),
      focus,
      deps,
    ),
  };
}
