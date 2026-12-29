/**
 * A PR's steps from its GitHub timeline (SW-1211), read by the live status pass and by `metrics rebuild`:
 * GitHub's own times, not the poll's.
 */
import { currentLogger } from "./logger.js";
import type { Run } from "./pr_state.js";

/** One timeline item as the metrics event it becomes; *id* is its GitHub node id. */
export type PrStep = { id: string; at: string } & (
  | { event: "pr.ready" | "pr.draft" }
  | {
      event: "pr.review";
      decision: "approved" | "changes_requested" | "commented" | "dismissed";
      reviewer: string;
    }
  | { event: "pr.queue"; action: "enqueued" }
  | { event: "pr.queue"; action: "dequeued"; reason: "merged" | "failed" | "manual" }
);

export interface PrTimeline {
  createdAt?: string;
  mergedAt?: string | null;
  steps: PrStep[];
}

type Node = {
  __typename?: string;
  id?: string;
  createdAt?: string;
  submittedAt?: string | null;
  state?: string;
  author?: { login?: string } | null;
  reason?: string | null;
  previousReviewState?: string;
  review?: { id?: string; author?: { login?: string } | null } | null;
};

// GitHub stalling must not hold the PR status lock.
const TIMEOUT_MS = 30_000;
// As github_app's retry: one warn per owner per 10 min, not one per PR per pass.
const REFUSED_MS = 10 * 60_000;
/** Owner → until when its timelines are read as the person. `gh pr view` keeps the App: only this query was refused. */
const refused = new Map<string, number>();

/** Runs *query* as the App when *token* is given, and as gh's own login when it isn't or the App is refused. Throws when both fail. */
async function graphql<T>(
  query: string,
  repo: string,
  run: Run,
  token: string | null | undefined,
): Promise<T> {
  const args = ["api", "graphql", "-f", `query=${query}`];
  const owner = repo.split("/")[0]?.toLowerCase() ?? "";
  if (token && (refused.get(owner) ?? 0) <= Date.now()) {
    const r = await run("gh", args, undefined, { GH_TOKEN: token }, TIMEOUT_MS);
    if (r.code === 0) return JSON.parse(r.stdout).data as T;
    refused.set(owner, Date.now() + REFUSED_MS);
    currentLogger().warn(
      `${repo}: reading a PR timeline as the GitHub App failed (${r.stderr.trim()}); retrying as gh's own login`,
    );
  }
  const r = await run("gh", args, undefined, undefined, TIMEOUT_MS);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `gh exit ${r.code}`);
  return JSON.parse(r.stdout).data as T;
}

const DECISION = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  COMMENTED: "commented",
} as const;

/** *n* as a step; *undone*: each dismissed review's id → its state before that. */
function stepOf(n: Node, undone: Map<string | undefined, string | undefined>): PrStep | null {
  const time = n.__typename === "PullRequestReview" ? n.submittedAt : n.createdAt;
  if (!n.id || !time || Number.isNaN(Date.parse(time))) return null;
  const base = { id: n.id, at: new Date(time).toISOString() };
  switch (n.__typename) {
    case "ReadyForReviewEvent":
      return { event: "pr.ready", ...base };
    case "ConvertToDraftEvent":
      return { event: "pr.draft", ...base };
    case "PullRequestReview": {
      // GitHub overwrites a dismissed review's state; a pending one is no decision.
      const state = undone.get(n.id) ?? n.state;
      const decision = DECISION[state as keyof typeof DECISION];
      // GitHub gives no author once the account is deleted, and shows it as `ghost`.
      return decision
        ? { event: "pr.review", ...base, decision, reviewer: n.author?.login ?? "ghost" }
        : null;
    }
    case "ReviewDismissedEvent": {
      const reviewer = n.review?.author?.login ?? "ghost";
      return { event: "pr.review", ...base, decision: "dismissed", reviewer };
    }
    case "AddedToMergeQueueEvent":
      return { event: "pr.queue", ...base, action: "enqueued" };
    case "RemovedFromMergeQueueEvent": {
      // `failed_checks`, `merge_conflict`, `git_tree_invalid`: free text on GitHub's side, so any other reason is a failure.
      const reason = n.reason === "merged" || n.reason === "manual" ? n.reason : "failed";
      return { event: "pr.queue", ...base, action: "dequeued", reason };
    }
    default:
      return null;
  }
}

/** *url*'s times and steps, oldest first, in one query. Throws when it can't be read. */
export async function prTimeline(
  url: string,
  repo: string,
  run: Run,
  token?: string | null,
): Promise<PrTimeline> {
  // shortcut: the newest 100 items; page when a PR gathers more reviews than that before a rebuild.
  const query = `{ resource(url:${JSON.stringify(url)}) { ... on PullRequest { createdAt mergedAt
    timelineItems(last:100, itemTypes:[READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT, PULL_REQUEST_REVIEW, REVIEW_DISMISSED_EVENT, ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT]) { nodes { __typename
      ... on ReadyForReviewEvent { id createdAt }
      ... on ConvertToDraftEvent { id createdAt }
      ... on PullRequestReview { id submittedAt state author { login } }
      ... on ReviewDismissedEvent { id createdAt previousReviewState review { id author { login } } }
      ... on AddedToMergeQueueEvent { id createdAt }
      ... on RemovedFromMergeQueueEvent { id createdAt reason } } } } } }`;
  type Reply = {
    resource?: {
      createdAt?: string;
      mergedAt?: string | null;
      timelineItems?: { nodes?: (Node | null)[] };
    } | null;
  };
  const pr = (await graphql<Reply | undefined>(query, repo, run, token))?.resource;
  if (!pr) throw new Error("no such pull request, or no access to it");
  const nodes = (pr.timelineItems?.nodes ?? []).filter((n) => n !== null);
  const undone = new Map(
    nodes.flatMap((n) => (n.review ? [[n.review.id, n.previousReviewState]] : [])),
  );
  const steps = nodes.flatMap((n) => stepOf(n, undone) ?? []);
  steps.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { createdAt: pr.createdAt, mergedAt: pr.mergedAt, steps };
}

/**
 * When the Changesets version PR behind release *tag* last entered the merge queue, and its URL; null when
 * the tag's commit has no such PR or it was never queued. Throws when it can't be read.
 */
export async function releaseQueuedAt(
  repo: string,
  tag: string,
  run: Run,
  token?: string | null,
): Promise<{ at: string; versionPr: string } | null> {
  const [owner, name] = repo.split("/");
  const query = `{ repository(owner:${JSON.stringify(owner)}, name:${JSON.stringify(name)}) { object(expression:${JSON.stringify(`${tag}^{commit}`)}) { ... on Commit {
    associatedPullRequests(first:5) { nodes { url headRefName mergedAt
      timelineItems(last:1, itemTypes:[ADDED_TO_MERGE_QUEUE_EVENT]) { nodes { ... on AddedToMergeQueueEvent { createdAt } } } } } } } } }`;
  type Reply = {
    repository?: {
      object?: {
        associatedPullRequests?: {
          nodes?: {
            url: string;
            headRefName: string;
            mergedAt: string | null;
            timelineItems: { nodes: { createdAt?: string }[] };
          }[];
        };
      } | null;
    } | null;
  };
  const commit = (await graphql<Reply | undefined>(query, repo, run, token))?.repository?.object;
  // changesets/action names its branch `changeset-release/<base>`.
  const pr = commit?.associatedPullRequests?.nodes?.find(
    (p) => p.mergedAt && p.headRefName.startsWith("changeset-release/"),
  );
  const at = pr?.timelineItems.nodes[0]?.createdAt;
  return pr && at ? { at: new Date(at).toISOString(), versionPr: pr.url } : null;
}
