/**
 * The workspace issue's status follows the lifecycle (SW-27, docs/workspace-lifecycle.md
 * § Issue status): In Progress at workspace create (SW-1320; `issue start` moves a workspace
 * made before that), In Review at `pr open`, Done at ship. Every move goes through `moveIssue`, which only moves forward (apart from the two
 * backward moves to in_progress) and turns a tracker refusal into a warning line. Picking the tracker can
 * fail first: `startIssue` and `claimIssue` throw ProjectError when no project fits the issue (pr_lifecycle
 * turns that into a warning line too).
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  issueRefsOf,
  issueTracker,
  projectOf,
  resolveProject,
  type TrackerAt,
} from "./issue_tracker.js";
import type { Issue, IssueTrackerStrategy, TrackerId } from "./issue_trackers/types.js";
import { recordEvent, runTag } from "./metrics.js";
import { loadConfigFile } from "./workspace_prompts.js";

export const ISSUE_POINTS = ["in_progress", "in_review", "merged", "done", "abandoned"] as const;
/**
 * A point in a workspace's life where its issue's status can move: `in_progress`, `in_review`,
 * `merged`, `done` or `abandoned`. {@link IssueStatuses} maps each to a tracker status. The list of points behind it is internal.
 *
 * @example
 * ```ts
 * import { type IssuePoint, type IssueStatuses } from "werkmeister-core/sdk";
 *
 * const point: IssuePoint = "in_review";
 * const statuses: IssueStatuses = {
 *   in_progress: "Doing",
 *   in_review: "Code Review",
 *   merged: null,
 *   done: "Done",
 *   abandoned: null,
 * };
 * console.log(statuses[point]);
 * ```
 */
export type IssuePoint = (typeof ISSUE_POINTS)[number];
/**
 * The tracker status to use at each point of a workspace's life: `in_progress`,
 * `in_review`, `merged`, `done` and `abandoned`. Each value is a Jira status
 * name, a GitHub label (or `closed` / `not planned`), or null to leave the
 * issue alone at that point.
 *
 * @example
 * ```ts
 * import { type IssueStatuses, startIssue } from "werkmeister-core/sdk";
 *
 * const statuses: IssueStatuses = {
 *   in_progress: "Doing",
 *   in_review: "Code Review",
 *   merged: null,
 *   done: "Done",
 *   abandoned: null,
 * };
 * console.log(await startIssue("/work/my-workspace", undefined, statuses));
 * ```
 */
export type IssueStatuses = Record<IssuePoint, string | null>;

const DEFAULTS: Record<TrackerId, IssueStatuses> = {
  jira: {
    in_progress: "In Progress",
    in_review: "In Review",
    merged: null,
    done: "Done",
    // No Won't Do in a default Jira workflow; the abandon comment says it wasn't shipped (SW-795).
    abandoned: "Done",
  },
  github: {
    in_progress: "status: in progress",
    in_review: "status: in review",
    merged: null,
    done: "closed",
    abandoned: "not planned",
  },
};

const RANK: Record<IssuePoint, number> = {
  in_progress: 1,
  in_review: 2,
  merged: 3,
  done: 4,
  abandoned: 4,
};

const blankToNull = (v: unknown): string | null =>
  v === null || v === undefined || String(v).trim() === "" ? null : String(v).trim();

/** A project's `issue_statuses` map (`<point>: name`, null skips) over the tracker's defaults. */
export function resolveIssueStatuses(
  map: Record<string, unknown>,
  tracker: TrackerId,
): IssueStatuses {
  const out = { ...DEFAULTS[tracker] };
  for (const point of ISSUE_POINTS)
    if (Object.hasOwn(map, point)) out[point] = blankToNull(map[point]);
  return out;
}

/** The statuses of the project `at` resolves to; throws ProjectError when none fits. */
export function issueStatuses(at?: TrackerAt): IssueStatuses {
  const project = resolveProject(at);
  return resolveIssueStatuses(project.issueStatuses, project.tracker);
}

/** 0 new, 1 in progress, 2 in review, 3 merged, 4 done: from the category, then the names. */
export function issuePosition(issue: Issue, statuses: IssueStatuses): number {
  const names = new Set(
    [issue.status, ...(issue.labels ?? [])].flatMap((n) => (n ? [n.trim().toLowerCase()] : [])),
  );
  const is = (point: IssuePoint) => {
    const s = statuses[point];
    return s !== null && names.has(s.toLowerCase());
  };
  if (issue.statusCategory === "done" || is("done")) return 4;
  if (is("merged")) return 3;
  if (is("in_review")) return 2;
  if (is("in_progress")) return 1;
  return issue.statusCategory === "indeterminate" ? 1 : 0;
}

/**
 * Move *ref* to *point* when that is forward (or *back* from review/merged to in_progress),
 * posting *comment* with the move. Returns one line for the caller's output; a tracker failure is that
 * line, not a throw (the caller has already picked *tracker*, which is where ProjectError comes from).
 * `alwaysComment` posts the comment even when the status is skipped or not forward.
 */
export async function moveIssue(
  tracker: IssueTrackerStrategy,
  ref: string,
  point: IssuePoint,
  statuses: IssueStatuses,
  opts: { comment: string; back?: boolean; alwaysComment?: boolean },
): Promise<string> {
  const status = statuses[point];
  try {
    if (status === null) {
      if (!opts.alwaysComment) return "";
      await tracker.updateIssue(ref, { comment: opts.comment });
      return `${ref} commented (no ${point} status configured)`;
    }
    const why: string[] = [];
    // One retry: a failed read during a long `pr open` was transient both times it was seen (SW-109).
    const issue = (await tracker.fetchIssue(ref, why)) ?? (await tracker.fetchIssue(ref, why));
    // Unread means the position is unknown, and a blind move could drag the issue back.
    if (!issue)
      return (
        `${ref} not moved to "${status}": could not read its current status ` +
        `(${[...new Set(why)].join("; ") || "no reason given"}); move it by hand: ` +
        `werkmeister issue update ${ref} --status ${JSON.stringify(status)} --comment ${JSON.stringify(opts.comment)}`
      );
    const pos = issuePosition(issue, statuses);
    if (!(RANK[point] > pos || (opts.back && pos >= 2 && pos < 4))) {
      if (opts.alwaysComment) await tracker.updateIssue(ref, { comment: opts.comment });
      // GitHub's status is only Open/Closed; the label says where it sits.
      const label = issue.labels?.find((l) =>
        ISSUE_POINTS.some((p) => statuses[p]?.toLowerCase() === l.toLowerCase()),
      );
      return `${ref} already ${issue.status ?? "past that"}${label ? ` (${label})` : ""}`;
    }
    await tracker.updateIssue(ref, { status, comment: opts.comment });
    return `${ref} → ${status}`;
  } catch (e) {
    return `${ref} not moved to "${status ?? point}": ${(e as Error).message}`;
  }
}

/** The first stage whose output/ holds no real file, or the JIT research phase. */
function currentStage(ws: string): string {
  let dirs: string[];
  try {
    dirs = fs
      .readdirSync(path.join(ws, "stages"))
      .filter((d) => /^\d+_/.test(d))
      .sort();
  } catch {
    return "research phase";
  }
  const empty = dirs.find((d) => {
    try {
      return !fs.readdirSync(path.join(ws, "stages", d, "output")).some((f) => !f.startsWith("."));
    } catch {
      return true;
    }
  });
  return `stage ${empty ?? dirs[0] ?? "01"}`;
}

// The SDK side of `werkmeister issue start`.
/**
 * Moves the workspace's issue (or issues) to "in progress" and comments which
 * stage the work started in. It only moves forward: an issue already in review
 * or done stays where it is. Runs in-process and calls the issue tracker
 * directly, not the werkmeister daemon.
 *
 * @param ws - The workspace folder's path.
 * @param tracker - The tracker to use. Defaults to the one {@link issueTracker} picks for the workspace.
 * @param statuses - The status names to use. Defaults to the configured ones
 *   (Jira: `In Progress`; GitHub: the `status: in progress` label).
 * @param only - Start these refs instead of the workspace's issue and its `group:` members.
 * @returns One line per issue, joined with `; `, e.g. `PROJ-12 → In Progress`;
 *   `no issue` when the workspace has none. A tracker that refuses the move
 *   gives a line saying so, not an error.
 *
 * @example
 * ```ts
 * import { startIssue } from "werkmeister-core/sdk";
 *
 * const line = await startIssue("/work/my-workspace");
 * console.log(line); // "PROJ-12 → In Progress"
 * ```
 */
export async function startIssue(
  ws: string,
  tracker?: IssueTrackerStrategy,
  statuses?: IssueStatuses,
  only?: string[],
): Promise<string> {
  const cfg = loadConfigFile(ws, null);
  // SW-1085: `issue start <ref>` starts that one; otherwise the workspace's issue and its group.
  const refs = only?.length ? only : issueRefsOf(cfg);
  if (!refs.length) return "no issue";
  const comment = `Work started: ${currentStage(ws)} in workspace ${path.basename(ws)}.`;
  return eachIssue(refs, async (ref) => {
    const at = { project: projectOf(cfg), text: ref };
    const s = statuses ?? issueStatuses(at);
    const line = await moveIssue(tracker ?? issueTracker(at), ref, "in_progress", s, { comment });
    // Moved here, or already in progress from the create-time claim (SW-1320): cycle starts now.
    // shortcut: matches moveIssue's line text, return a position from moveIssue if a third caller needs it.
    const now = s.in_progress?.toLowerCase();
    const already = line.toLowerCase();
    if (
      line === `${ref} → ${s.in_progress}` ||
      (!!now && (already === `${ref.toLowerCase()} already ${now}` || already.endsWith(`(${now})`)))
    )
      recordEvent({
        event: "issue.start",
        workspace: path.basename(ws),
        ticket: ref,
        ...runTag(ws),
      });
    return line;
  });
}

/**
 * `workspace new`'s claim (SW-1320): the issue and each `group:` member to in_progress, naming the
 * workspace and machine, so a second machine's ready list leaves them out. No metric: cycle time
 * still starts at `issue start`.
 */
export async function claimIssue(
  ws: string,
  tracker?: IssueTrackerStrategy,
  statuses?: IssueStatuses,
): Promise<string> {
  const cfg = loadConfigFile(ws, null);
  const comment = `Workspace ${path.basename(ws)} created on ${os.hostname()}.`;
  return eachIssue(issueRefsOf(cfg), (ref) => {
    const at = { project: projectOf(cfg), text: ref };
    return moveIssue(
      tracker ?? issueTracker(at),
      ref,
      "in_progress",
      statuses ?? issueStatuses(at),
      {
        comment,
      },
    );
  });
}

/** *move* for each ref, one at a time, as one `; `-joined line of the non-empty results. */
export async function eachIssue(
  refs: string[],
  move: (ref: string) => Promise<string>,
): Promise<string> {
  const lines: string[] = [];
  for (const ref of refs) lines.push(await move(ref));
  return lines.filter(Boolean).join("; ");
}
