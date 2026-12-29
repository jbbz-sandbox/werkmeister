/**
 * The one door every issue read and write goes through. Each issue tracker
 * belongs to a project (`projects:` in ~/.werkmeister/config.yaml, projects.ts):
 * callers ask `issueTracker()` with the workspace's project or an issue ref, and
 * never name a tracker. There is no machine-wide tracker (design: per-project
 * issue trackers).
 *
 *   jira   — refs are issue keys (`PROJ-12`), on the project's site.
 *   github — issues are per repo (`owner/repo#12`), so the tracker spans the
 *            project's repos, else the services registry's (`repos:`) under its org.
 *
 * A workspace's issue is `issue_id` in workspace.yml and `ISSUE_ID` in its
 * .env. Workspaces made before the rename hold `jira_id` / `github_issue` and
 * `JIRA_ID` / `GITHUB_ISSUE`: those are read, never written.
 */

import type { GlobalConfig } from "./config.js";
import { WorkspaceError } from "./errors.js";
import { github, githubTracker } from "./issue_trackers/github.js";
import { jira, jiraTracker } from "./issue_trackers/jira.js";
import type {
  Issue,
  IssueAttachment,
  IssueTrackerStrategy,
  TrackerId,
} from "./issue_trackers/types.js";
import { isCatchAll, loadProjects, type Project } from "./projects.js";

export {
  GITHUB_ISSUE_PATTERN,
  ghBin,
  githubIssueRepos,
  normalizeGithubIssue,
} from "./issue_trackers/github.js";
export { savedAttachmentPath } from "./issue_trackers/jira.js";
export type {
  AssignResult,
  Issue,
  IssueAttachment,
  IssueComment,
  IssueKind,
  IssueParent,
  IssueTrackerStrategy,
  IssueUpdate,
  NewIssue,
  TrackerAuth,
  TrackerId,
} from "./issue_trackers/types.js";
export { TRACKER_IDS } from "./issue_trackers/types.js";
export type { Board, Project } from "./projects.js";
export { werkmeisterIssuesScope } from "./projects.js";

// Scope-less trackers, for a label, an example or a ref's shape; never to resolve a project.
const REGISTRY: Record<TrackerId, IssueTrackerStrategy> = { jira, github };

export function trackerById(id: TrackerId): IssueTrackerStrategy {
  return REGISTRY[id];
}

/** No project fits a lookup: a command that acts on an issue stops here; display callers show nothing. */
export class ProjectError extends WorkspaceError {
  /** @param ambiguous - True when two or more scopes hold the ref (not `code`: that keeps the WORKSPACE error print). */
  constructor(
    message: string,
    readonly ambiguous = false,
  ) {
    super(message);
    this.name = "ProjectError";
  }
}

/** A project's tracker, bound to its scope. */
export function projectTracker(project: Project): IssueTrackerStrategy {
  return project.tracker === "jira"
    ? jiraTracker(project.scope, project.name)
    : githubTracker(project.scope);
}

/**
 * Tells {@link issueTracker} which project's tracker to pick: by project name, or by an
 * issue ref found in some text. Leave both out for the default project.
 *
 * @example
 * ```ts
 * import { issueTracker, type TrackerAt } from "werkmeister-core/sdk";
 *
 * const at: TrackerAt = { project: "payments", text: "PAY-81" };
 * const tracker = issueTracker(at);
 * console.log(tracker.label, tracker.url("PAY-81"));
 * ```
 */
export interface TrackerAt {
  /** A project name from the config's `projects:` (a workspace's `project:`). A name not found there is an error. */
  project?: string;
  /** Any text with an issue ref in it (an issue key, branch name, URL); used when `project` is absent. */
  text?: string;
}

const ADD = "werkmeister project add";

/**
 * The project a lookup lands in: `project` by name; else the project whose scope holds the
 * ref in `text` (a specific scope, then a `known_issues` key, then a catch-all; among catch-alls only, the default);
 * else the `default: true` project; else the only one. Throws {@link ProjectError} when
 * none fits, or when several specific scopes hold the ref. *cfg* is a config not yet saved (migration).
 */
export function resolveProject(at: TrackerAt = {}, cfg?: GlobalConfig): Project {
  const projects = loadProjects(cfg);
  if (!projects.length) throw new ProjectError(`this machine has no projects; add one with ${ADD}`);
  const names = projects.map((p) => p.name).join(", ");
  const name = at.project?.trim();
  if (name) {
    const named = projects.find((p) => p.name === name);
    if (named) return named;
    throw new ProjectError(
      `project "${name}" is not in projects: of the config (${names}); add it with ${ADD}`,
    );
  }
  const text = at.text ?? "";
  const holding = text
    ? projects.filter((p) => {
        const t = projectTracker(p);
        const ref = t.parseRef(text);
        return !!ref && t.holds(ref);
      })
    : [];
  // Two `default: true` is a config problem (projectProblems): then no project is the default, as in defaultProject.
  const defaults = projects.filter((p) => p.default);
  const def = defaults.length === 1 ? defaults[0] : undefined;
  const specific = holding.filter((p) => !isCatchAll(p));
  if (!specific.length) {
    // SW-1557: a known-issues key that no project tracks is on the site of the project naming it, not the default's.
    const naming = projects.filter(
      (p) => p.knownIssues && projectTracker(p).parseRef(text)?.split("-")[0] === p.knownIssues,
    );
    // Projects on one site can share it: any of them reaches it.
    if (new Set(naming.map((p) => p.scope.site)).size > 1)
      throw new ProjectError(
        `${naming[0].knownIssues} is the known_issues of projects on more than one site (${naming.map((p) => p.name).join(", ")}); run this in a workspace of one of them`,
        true,
      );
    if (naming.length) return naming.find((p) => p === def) ?? naming[0];
  }
  const pool = specific.length ? specific : holding;
  const pick = pool.length === 1 ? pool[0] : specific.length ? null : pool.find((p) => p === def);
  if (pick) return pick;
  if (pool.length) {
    const ref = projectTracker(pool[0]).parseRef(text);
    throw new ProjectError(
      `${ref} is in the scope of more than one project (${pool.map((p) => p.name).join(", ")}); pick one with --project <name>`,
      true,
    );
  }
  const fallback = def ?? (projects.length === 1 ? projects[0] : null);
  if (fallback) return fallback;
  const why = [
    text && `"${text}" is in no project's scope`,
    defaults.length > 1
      ? `only one project may set default: true (${defaults.map((p) => p.name).join(", ")})`
      : !text && "no project is the default",
  ].filter(Boolean);
  throw new ProjectError(`${why.join("; ")} (projects: ${names}); pass --project <name>`);
}

/** {@link resolveProject}, or null when no project fits. */
export function projectFor(at: TrackerAt = {}): Project | null {
  try {
    return resolveProject(at);
  } catch (e) {
    if (e instanceof ProjectError) return null;
    throw e;
  }
}

/** The one project marked `default: true`; null when none, or more than one. */
export function defaultProject(): Project | null {
  const marked = loadProjects().filter((p) => p.default);
  return marked.length === 1 ? marked[0] : null;
}

/**
 * Returns the issue tracker (Jira, GitHub, ...) of the project a lookup lands in:
 * the project named by `at.project`, else the one whose scope holds the issue ref in
 * `at.text`, else the default project, else the only one. Runs in-process and only
 * reads the config; the tracker's own methods make the network calls.
 *
 * @param at - Where the lookup happens. `project` is a project name from the
 *   config's `projects:`; `text` is any text holding an issue ref (a key, a URL,
 *   a branch name). Omit it for the default project's tracker.
 * @returns The tracker: parse refs with `parseRef`, build links with `url`,
 *   read issues with `fetchIssue`.
 * @throws `ProjectError` (a `WorkspaceError`) when no project fits; display callers use {@link issueTrackerOrNull}.
 *
 * @example
 * ```ts
 * import { issueTracker } from "werkmeister-core/sdk";
 *
 * const tracker = issueTracker({ text: "feature/PROJ-42-login" });
 * const ref = tracker.parseRef("feature/PROJ-42-login");
 * if (ref) console.log(tracker.url(ref));
 * ```
 */
export function issueTracker(at?: TrackerAt): IssueTrackerStrategy {
  return projectTracker(resolveProject(at));
}

/**
 * {@link issueTracker} for display callers: null when no project fits, so they show no link
 * instead of failing.
 *
 * @param at - As for {@link issueTracker}.
 * @returns The tracker, or null.
 *
 * @example
 * ```ts
 * import { issueTrackerOrNull } from "werkmeister-core/sdk";
 *
 * const url = issueTrackerOrNull({ text: "PROJ-42" })?.url("PROJ-42") ?? null;
 * console.log(url ?? "no link");
 * ```
 */
export function issueTrackerOrNull(at?: TrackerAt): IssueTrackerStrategy | null {
  const project = projectFor(at);
  return project ? projectTracker(project) : null;
}

/**
 * A new workspace's project (SW-104): `named`, else the one whose scope holds
 * `issueId`, else the default (or only) one. Null with no issue and no name.
 * Throws {@link ProjectError} when none fits, or when the project's tracker can't
 * read the ref. Scope only picks the project: a named or default one may hold
 * refs outside it.
 */
export function projectForIssue(issueId: string, named = ""): Project | null {
  if (!issueId && !named) return null;
  const project = resolveProject({ project: named, text: issueId });
  const tracker = projectTracker(project);
  if (issueId && !tracker.parseRef(issueId))
    throw new ProjectError(
      `${issueId} isn't a ${tracker.label} issue in project ${project.name} (e.g. ${tracker.refExample})`,
    );
  return project;
}

/**
 * SW-925: the project whose `repos:` lists these checkouts; null when none does. Throws
 * {@link ProjectError} naming each mapped repo's project when they map to more than one.
 */
export function projectForRepos(repos: readonly string[], cfg?: GlobalConfig): Project | null {
  const projects = loadProjects(cfg);
  const owners = repos
    .map((repo) => ({ repo, of: projects.filter((p) => p.repos.includes(repo)) }))
    .filter((r) => r.of.length);
  const picked = [...new Set(owners.flatMap((r) => r.of))];
  if (picked.length <= 1) return picked[0] ?? null;
  const each = owners.map((r) => `${r.repo} → ${r.of.map((p) => p.name).join("/")}`);
  throw new ProjectError(
    `repos map to more than one project (${each.join(", ")}); pass --project <name>`,
  );
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** A workspace.yml's project; "" when none. */
export function projectOf(data: Record<string, unknown> | null | undefined): string {
  return str(data?.project);
}

/** A workspace.yml's issue ref: `issue_id`, else the pre-rename `jira_id` / `github_issue`; "" when none. */
export function issueIdOf(data: Record<string, unknown> | null | undefined): string {
  return str(data?.issue_id) || str(data?.jira_id) || str(data?.github_issue);
}

/** A workspace.yml's `group:` members, from a list or a comma-separated string (SW-500). */
export function groupOf(data: Record<string, unknown> | null | undefined): string[] {
  const group = data?.group;
  const members = Array.isArray(group) ? group : String(group ?? "").split(",");
  return members.map((m) => String(m).trim()).filter(Boolean);
}

/** The issue refs a workspace's status moves cover: its issue, then each `group:` member (SW-500). */
export function issueRefsOf(data: Record<string, unknown> | null | undefined): string[] {
  const lead = issueIdOf(data);
  if (!lead) return [];
  return [...new Set([lead, ...groupOf(data)])];
}

/** A workspace .env's issue ref: `ISSUE_ID`, else the pre-rename `JIRA_ID` / `GITHUB_ISSUE`; "" when none. */
export function issueIdOfMeta(meta: Record<string, string>): string {
  return str(meta["ISSUE_ID"]) || str(meta["JIRA_ID"]) || str(meta["GITHUB_ISSUE"]);
}

/** `[ref, url]` for a workspace's issue from its .env metadata, or null; no url when no project fits. */
export function issueLink(meta: Record<string, string>): [string, string | null] | null {
  const ref = issueIdOfMeta(meta);
  if (!ref) return null;
  return [ref, issueTrackerOrNull({ project: meta["PROJECT"], text: ref })?.url(ref) ?? null];
}

const MAX_DESCRIPTION = 4000;
const MAX_COMMENTS = 10;
const MAX_COMMENT = 1000;

/** `name.png (12.3 KB, image/png)`: one attachment as `issue view` lists it (issue.md has its own parseable line). */
export function attachmentLine(a: IssueAttachment): string {
  const size = a.size < 1024 ? `${a.size} B` : `${(a.size / 1024).toFixed(1)} KB`;
  return `${a.filename} (${size}${a.mimeType ? `, ${a.mimeType}` : ""})`;
}

/**
 * Plain-text briefing of an issue (title, status line, description, recent
 * comments): refine's background context and the form pre-fill's input.
 */
export function issueBriefing(issue: Issue, opts: { full?: boolean } = {}): string {
  const lines: string[] = [`${issue.ref}: ${issue.title ?? "(no title)"}`];
  const meta = [
    issue.status && `Status: ${issue.status}`,
    issue.type && `Type: ${issue.type}`,
    issue.assignee && `Assignee: ${issue.assignee}`,
  ].filter(Boolean);
  if (meta.length) lines.push(meta.join(" · "));
  const parent = issue.parent;
  if (parent) lines.push(`Parent: ${parent.ref}${parent.title ? ` ${parent.title}` : ""}`);
  const describe = (label: string, d: string) => {
    // SW-324: say so when the cap drops text; `issue view` passes full to print it all.
    const left = opts.full ? 0 : Math.max(0, d.length - MAX_DESCRIPTION);
    lines.push("", label, left ? d.slice(0, MAX_DESCRIPTION) : d);
    if (left) lines.push(`[cut: ${left} more characters not shown]`);
  };
  if (issue.description) describe("Description:", issue.description);
  if (parent?.description) describe("Parent description:", parent.description);
  const files = issue.attachments ?? [];
  if (files.length) {
    lines.push(
      "",
      `Attachments (${files.length}; save them with \`issue view --attachments <dir>\`):`,
    );
    for (const a of files) lines.push(`- ${attachmentLine(a)}`);
  }
  const comments = issue.comments ?? [];
  if (comments.length) {
    lines.push(
      "",
      `Comments (last ${Math.min(comments.length, MAX_COMMENTS)} of ${comments.length}):`,
    );
    for (const c of comments.slice(-MAX_COMMENTS)) {
      const when = c.created ? ` ${c.created.slice(0, 10)}` : "";
      lines.push(`- [${c.author}${when}] ${c.body.slice(0, MAX_COMMENT)}`);
    }
  }
  return lines.join("\n");
}
