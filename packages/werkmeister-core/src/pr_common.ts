/**
 * What several PR commands share: the PR view and callback types, the locks,
 * picking PR files, fetch and push, fixup counts, and the texts they all print.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { dotDir, isFixture } from "./config.js";
import { type IssueStatuses, issueStatuses } from "./issue_status.js";
import { issueRefsOf, issueTracker, ProjectError, projectOf } from "./issue_tracker.js";
import type { IssueTrackerStrategy } from "./issue_trackers/types.js";
import { recordEvent, runTag } from "./metrics.js";
import type { Deps } from "./pr_deps.js";
import { prRulesPath } from "./pr_guard.js";
import { PAST_MERGE, type PrFile, prFileDir, type Run, statusOf } from "./pr_state.js";
import { warn } from "./reporter.js";
import { WorkspaceError } from "./sandbox.js";
import { loadConfigFile } from "./workspace_prompts.js";

/** The tracker and statuses that move *ref*, the issue of the workspace whose config is *cfg*. */
export function trackingOf(
  cfg: Record<string, unknown> | null,
  ref: string,
  deps: Deps,
): { tracker: IssueTrackerStrategy; statuses: IssueStatuses } {
  const at = { project: projectOf(cfg), text: ref };
  return {
    tracker: deps.tracker ?? issueTracker(at),
    statuses: deps.statuses ?? issueStatuses(at),
  };
}

/** *move* with *ref*'s tracker; no project for it is a warning line, so the PR or close-out goes on. */
export async function withTracking(
  cfg: Record<string, unknown> | null,
  ref: string,
  deps: Deps,
  move: (t: { tracker: IssueTrackerStrategy; statuses: IssueStatuses }) => Promise<string>,
): Promise<string> {
  let t: ReturnType<typeof trackingOf>;
  try {
    t = trackingOf(cfg, ref, deps);
  } catch (e) {
    if (e instanceof ProjectError) return `${ref} not moved: ${e.message}`;
    throw e;
  }
  return move(t);
}

/** SW-381: a fixture pushes, even a dry run, only to a local origin (its bare repo), never to GitHub. */
export async function fixtureSkipsPush(dir: string, deps: Deps): Promise<boolean> {
  if (!isFixture()) return false;
  const origin = (await deps.run("git", ["-C", dir, "remote", "get-url", "origin"])).stdout.trim();
  return !/^(\/|\.|file:)/.test(origin);
}

// SW-410: during its incidents GitHub refuses SSH auth now and then; a try seconds later often works.
export const TRANSIENT_PUSH =
  /Permission denied \(publickey\)|Could not read from remote repository|Connection (closed|reset|timed out)/;
export const PUSH_RETRY_MS = [10_000, 30_000];
export const GITHUB_HINT =
  "if `ssh -T git@github.com` fails too, GitHub may be having trouble (githubstatus.com); rerun `werkmeister pr open` once it passes";

/**
 * Fetch origin's *base* into `refs/remotes/origin/<base>`, and write no other ref (SW-1674): an agent can write a
 * PR file's `base:`, and one like `+main:refs/heads/x` is a refspec that writes another workspace's ref in the
 * shared clone. No tags, and no auto-repack there either (SW-1125). Nor into a submodule: the branch brings its git
 * config, which can name a command (SW-1782).
 */
export async function fetchBase(
  dir: string,
  base: string,
  deps: Pick<Deps, "run">,
  timeoutMs?: number,
) {
  // It would make the refspec a pattern that updates every branch.
  if (base.includes("*"))
    return { code: 1, stdout: "", stderr: `base: ${base} is not a branch name` };
  const quiet = ["-c", "gc.auto=0", "-c", "maintenance.auto=false"];
  const refspec = `+refs/heads/${base}:refs/remotes/origin/${base}`;
  const fetch = ["fetch", "-q", "--no-tags", "--no-recurse-submodules", "--", "origin", refspec];
  return deps.run("git", ["-C", dir, ...quiet, ...fetch], undefined, undefined, timeoutMs);
}

export async function pushWithRetry(dir: string, branch: string, deps: Deps) {
  const push = () => deps.run("git", ["-C", dir, "push", "-u", "origin", "--", branch]);
  let r = await push();
  for (const ms of PUSH_RETRY_MS) {
    if (r.code === 0 || !TRANSIENT_PUSH.test(r.stderr)) break;
    await deps.sleep(ms);
    r = await push();
  }
  return r;
}

export const SHA = /^[0-9a-f]{40,64}$/;

export const sha = (s: string) => {
  if (!SHA.test(s)) throw new Error("no tree");
  return s;
};

// A failed test by line shape, turbo's `<pkg>:<task>: ` prefix allowed: a passing name can hold "not ok",
// × or FAIL (SW-1230, SW-1329). node:test TAP `not ok N`, its spec `✖ name`, vitest's `× name` and `FAIL  file`.
export const FAILING_TEST = /^\s*(?:\S+:\s+)?(?:not ok \d+\b|[✖×] |FAIL )/m;

/** A failed row's output: the failing test lines above the tail (first 20), then the last `tail` lines (SW-317). */
export function failedRowExcerpt(output: string, tail: number): string {
  const lines = output.trimEnd().split("\n");
  const failing = lines
    .slice(0, -tail)
    .filter((l) => FAILING_TEST.test(l))
    .slice(0, 20);
  return [...failing, ...lines.slice(-tail)].join("\n");
}

/** SW-1651: a `hold:` is how the PR file records a draft, which keeps its launcher slot; for one the file didn't ask for. */
export const DRAFT_HOLD = "it is a draft on GitHub";
export const draftLine = (url: string) =>
  `  hold: ${DRAFT_HOLD} — once it can merge, run gh pr ready ${url} and empty \`hold:\` in the PR file`;

/** A merged PR whose worktree has since moved on to a follow-up PR file. */
export function superseded(f: PrFile, all: PrFile[]): boolean {
  return (
    PAST_MERGE.has(statusOf(f)) &&
    all.some((g) => g !== f && g.dir === f.dir && !PAST_MERGE.has(statusOf(g)))
  );
}

/** *only* names a file stem or a worktree; a worktree with several files narrows them by *keep*. */
export function selectFiles(
  ws: string,
  all: PrFile[],
  only: string | undefined,
  keep: (f: PrFile) => boolean,
): PrFile[] {
  let found = all;
  let files = all.filter(keep);
  if (only) {
    found = files = all.filter((f) => f.stem === only || f.dir === only);
    if (files.length > 1) files = files.filter(keep);
  }
  if (!files.length) {
    // Files exist but none qualify: name each one's status, not "write a file" (SW-199).
    if (found.length)
      throw new WorkspaceError(
        found
          .map(
            (f) =>
              `${path.basename(f.path)} is at status: ${statusOf(f)}; set status: approved to open it.`,
          )
          .join("\n"),
      );
    const where = prFileDir(ws) ?? "this workspace (no stage holds PR files)";
    const format = `format: ${prRulesPath(ws)}`;
    throw new WorkspaceError(
      only
        ? `No PR file for ${only} in ${where} (${format}).`
        : `No matching PR file in ${where}. Write pr-<worktree>[-<slug>].md there (${format}) and have the person set status: approved.`,
    );
  }
  return files;
}

export const PR_LOCK_BUSY = "another PR status pass is running";
const PR_LOCK_WAIT_MS = 30_000;

/** Runs *fn* holding `<ws>/.werkmeister/pr-status.lock`, waiting up to 30 s for another holder; `undefined` when it never frees. */
export async function withPrLock<T>(
  ws: string,
  deps: Deps,
  fn: () => Promise<T>,
): Promise<T | undefined> {
  const file = path.join(dotDir(ws), "pr-status.lock");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // shortcut: polls rather than watches; two passes at once are rare and the wait is seconds.
  for (let waited = 0; !takeLock(file); waited += 100) {
    if (waited >= PR_LOCK_WAIT_MS) return undefined;
    await deps.sleep(100);
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/** Logs a PR metrics event at GitHub's or the tag's time *at*; with no time or URL, warns and logs nothing rather than use the local clock (SW-779). */
export function recordPrEvent(
  ws: string,
  event: "pr.open" | "pr.merged" | "release",
  pr: string,
  at: string | null | undefined,
  tag?: string,
): void {
  if (!pr || !at || Number.isNaN(Date.parse(at))) {
    warn(`metrics: no ${pr ? "time" : "PR URL"} for ${event} ${pr}`);
    return;
  }
  const base = prEventBase(ws, pr);
  recordEvent(
    event === "release" ? { event, ...base, tag: tag ?? "" } : { event, ...base },
    new Date(at).toISOString(),
  );
}

/** The fields each PR metrics line of the workspace at *ws* starts with. */
export function prEventBase(ws: string, pr: string) {
  const ticket = issueRefsOf(loadConfigFile(ws, null))[0];
  return { workspace: path.basename(ws), ...(ticket && { ticket }), pr, ...runTag(ws) };
}

// The literal path: GitHub always reports `/`, while FRAGMENT_REL is built with path.join.
export const touchesFragment = (v: PrView): boolean =>
  (v.files ?? []).some((f) => f.path === ".werkmeister/services.yaml");

export const shippedComment = (files: PrFile[]): string =>
  `Shipped: ${files.map((f) => `${f.fm["release"] === "none" ? "merge, no release" : (f.fm["release"] ?? "merge")} — ${f.fm["url"]}`).join("; ") || "no PRs"}`;

/**
 * One message owed to the Claude session that opened a PR, for example that
 * the PR merged or a check failed. {@link watchPrs} returns these in `desktop`
 * when called with `desktop: true`, for you to deliver to sessions open in the
 * Claude desktop app.
 *
 * @example
 * ```ts
 * import { type PrCallback, watchPrs } from "werkmeister-core/sdk";
 *
 * const { desktop } = await watchPrs({ desktop: true });
 * const owed: PrCallback[] = desktop.filter((cb) => cb.hostSession !== null);
 * for (const cb of owed) console.log(`${cb.hostSession}: ${cb.message}`);
 * ```
 */
export interface PrCallback {
  /** The workspace folder's absolute path. */
  ws: string;
  /** The PR's code worktree directory name. */
  dir: string;
  /** The PR's GitHub URL. */
  url: string;
  /** The Claude Code session id to resume with the message. */
  session: string;
  /** The folder the session started in, which resuming it needs; null when the PR was opened by an older werkmeister. */
  sessionDir: string | null;
  /** The desktop app's `local_…` session id when the PR was opened there, else null. Such a session must get the message through the desktop app, not a headless resume. */
  hostSession: string | null;
  /** The text to send the session, e.g. "PR … merged. Run `werkmeister pr status` …". */
  message: string;
}

const LOCK_STALE_MS = 15 * 60_000;
/**
 * A pull request as `gh pr view --json` reports it: the fields werkmeister
 * reads to track a PR. Every field is optional. {@link refreshPrStatus}
 * returns one per PR still open, in `views`; the checks, reviews, comments and
 * merge-conflict fields are filled only for an open PR.
 *
 * @example
 * ```ts
 * import { type PrView, refreshPrStatus, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const { views } = await refreshPrStatus(await resolveWorkspaceDir("my-workspace"));
 * const failing = (v: PrView) =>
 *   (v.statusCheckRollup ?? []).filter((c) => (c.conclusion ?? c.state) === "FAILURE");
 * for (const [file, v] of views)
 *   console.log(
 *     file,
 *     v.mergeable,
 *     failing(v).map((c) => c.name ?? c.context),
 *   );
 * ```
 */
export interface PrView {
  /** `OPEN`, `MERGED` or `CLOSED`. */
  state?: string;
  /** When the PR was opened, UTC ISO (e.g. `2026-11-21T17:15:49Z`). */
  createdAt?: string;
  /** When it merged, UTC ISO; null until then. */
  mergedAt?: string | null;
  /** The merge commit; null until merged. */
  mergeCommit?: {
    /** Its SHA. */
    oid?: string;
  } | null;
  /** `APPROVED`, `CHANGES_REQUESTED` or `REVIEW_REQUIRED`; empty when no review is required. */
  reviewDecision?: string;
  /** Each reviewer's most recent review. */
  latestReviews?: Array<{
    /** e.g. `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`. */
    state?: string;
  }>;
  /** The PR number on GitHub. */
  number?: number;
  /** SHA of the PR branch's head commit. */
  headRefOid?: string;
  /** The branch the PR merges into. */
  baseRefName?: string;
  /** `MERGEABLE`, `CONFLICTING` or `UNKNOWN` (GitHub still computing). */
  mergeable?: string;
  /** The head commit's checks: GitHub Actions check runs and commit statuses mixed. */
  statusCheckRollup?: Array<{
    /** `CheckRun` or `StatusContext`, which says which of the fields below are set. */
    __typename?: string;
    /** A check run's name. */
    name?: string;
    /** A commit status's name. */
    context?: string;
    /** A check run's result (e.g. `SUCCESS`, `FAILURE`); empty while it runs. */
    conclusion?: string;
    /** A commit status's state (e.g. `SUCCESS`, `FAILURE`, `PENDING`). */
    state?: string;
    /** A check run's page. */
    detailsUrl?: string;
    /** A commit status's page. */
    targetUrl?: string;
    /** When the check run or commit status started (ISO time). */
    startedAt?: string;
    /** When a check run finished (ISO time); unset while it runs. */
    completedAt?: string;
  }>;
  /** Every submitted review, oldest first. */
  reviews?: Array<{
    /** GraphQL node id (`PRR_…`). */
    id?: string;
    /** Who submitted it. */
    author?: {
      /** GitHub username. */
      login?: string;
    };
    /** e.g. `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`. */
    state?: string;
    /** The review's top-level text (Markdown); empty for a bare approval. */
    body?: string;
    /** ISO 8601 time it was submitted. */
    submittedAt?: string;
  }>;
  /** Conversation comments on the PR, oldest first (not line comments). */
  comments?: Array<{
    /** GraphQL node id (`IC_…`). */
    id?: string;
    /** Who wrote it. */
    author?: {
      /** GitHub username. */
      login?: string;
    };
    /** The comment text (Markdown). */
    body?: string;
    /** ISO 8601 time it was posted. */
    createdAt?: string;
  }>;
  /** The files the PR changes. */
  files?: Array<{
    /** Repo-relative path. */
    path?: string;
  }>;
}

export const FAILED_RUN = new Set(["FAILURE", "TIMED_OUT", "STARTUP_FAILURE"]);
export const FAILED_STATUS = new Set(["FAILURE", "ERROR"]);
export const PENDING_STATUS = new Set(["PENDING", "EXPECTED"]);
// SW-1729: each message that names a push says when the gate follows it, as rule 5 does.
export const AFTER_REVIEW = "once its automated review is in (rule 5)";

// SW-1379: each command matches a workspace allow rule (hooks_gen.ts GIT_EXACT, `add`), and none opens an
// editor, as `rebase --continue` alone does. `-C REBASE_HEAD` keeps the author and message; `--no-edit` doesn't.
// shortcut: the rebase rule names main only, so another base asks; and git's rare rebase.backend=apply stays stopped at
// `--continue` after the commit (`--merge` in the step and its rule would fix that).
export const handRebaseSteps = (wt: string, base: string) =>
  [
    "Finish by hand from the workspace root, each command on its own, as written (no cd, -c or &&):",
    `  git -C ${wt} rebase --no-update-refs origin/${base}`,
    `Never hand-merge a generated file: take ${base}'s copy and regenerate it.`,
    // SW-1649: union keeps both sides' lines without a conflict, so a stale line is committed unseen.
    `One marked merge=union in .gitattributes is never named as a conflict: at each stop, check every \`linguist-generated\` file in \`git -C ${wt} diff --cached --stat\` too.`,
    "At each stop, resolve the files it names, then:",
    `  git -C ${wt} add <file>`,
    `  git -C ${wt} commit -C REBASE_HEAD`,
    `  git -C ${wt} rebase --continue`,
    'If the commit says there is nothing to commit, go on to rebase --continue. Done at "Successfully rebased".',
  ].join("\n");

export const LOCK_BUSY = "another PR watch pass is running";

export function takeLock(file: string): boolean {
  for (let i = 0; i < 2; i++) {
    try {
      fs.closeSync(fs.openSync(file, "wx"));
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        // A pass that died holding it would block every later one.
        if (Date.now() - fs.statSync(file).mtimeMs < LOCK_STALE_MS) return false;
        fs.rmSync(file, { force: true });
      } catch {
        /* released meanwhile: try again */
      }
    }
  }
  return false;
}

/** Merge commits on HEAD since `origin/<base>`, or null when git can't count them; the gate (SW-733) and `pr push` (SW-717) refuse any. */
export async function mergesFromBase(dir: string, base: string, run: Run): Promise<number | null> {
  const r = await run("git", [
    "-C",
    dir,
    "rev-list",
    "--merges",
    "--count",
    `origin/${base}..HEAD`,
  ]);
  return r.code ? null : Number(r.stdout.trim() || 0);
}

/** The `fixup!`, `squash!` and `amend!` commits in `<onto>..HEAD`. */
export const FOLD_ADVICE = (n: number) =>
  "unfolded fixup commits: run `werkmeister pr autosquash` (`werkmeister pr rebase --autosquash <repo>` " +
  `when it refuses on a generated file), then rerun the gate (${n} fixup!/squash!/amend! commit${n === 1 ? "" : "s"})`;

export async function countFolds(
  dir: string,
  onto: string,
  deps: Pick<Deps, "run">,
): Promise<number> {
  return (await deps.run("git", ["-C", dir, "log", "--format=%s", `${onto}..HEAD`])).stdout
    .split("\n")
    .filter((s) => /^(fixup|squash|amend)! /.test(s)).length;
}
