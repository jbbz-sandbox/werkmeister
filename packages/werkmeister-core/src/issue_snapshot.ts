/**
 * The workspace's own copy of its issue (`.werkmeister/issue.md`): fetched once at
 * creation, refreshed only by `werkmeister workspace init --refresh-issue`. The
 * source of record the brief and AGENTS.md point at (docs/context-strategies.md).
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { dotDir } from "./config.js";
import {
  type IssueAttachment,
  type IssueComment,
  type IssueTrackerStrategy,
  issueTracker,
  issueTrackerOrNull,
  type TrackerId,
} from "./issue_tracker.js";
import type { IssueRef } from "./strategies/types.js";

export const issueCopyPath = (root: string) => path.join(dotDir(root), "issue.md");

/**
 * An issue as fetched for a new workspace, the copy saved as its
 * `.werkmeister/issue.md`. Pass one as `issue` in {@link CreateOptions} when you have
 * already fetched it, so {@link createWorkspace} doesn't fetch it again.
 *
 * @example
 * ```ts
 * import { createWorkspace, type IssueSnapshot, issueTracker } from "werkmeister-core/sdk";
 *
 * const tracker = issueTracker({ text: "PROJ-12" });
 * const issue = await tracker.fetchIssue("PROJ-12");
 * if (issue) {
 *   const snapshot: IssueSnapshot = {
 *     ref: issue.ref,
 *     url: issue.url ?? null,
 *     tracker: tracker.id,
 *     title: issue.title ?? "",
 *     status: issue.status ?? "",
 *     body: issue.description ?? "",
 *     comments: issue.comments ?? [],
 *     fetchedAt: new Date().toISOString(),
 *   };
 *   await createWorkspace({ feature: "proj-12", issue_id: issue.ref }, { issue: snapshot });
 * }
 * ```
 */
export interface IssueSnapshot {
  /** The canonical ref: `PROJ-12`, `owner/repo#12`. */
  ref: string;
  /** The issue's web page; null when the tracker has none. */
  url: string | null;
  /** The tracker it came from: `jira` or `github`. */
  tracker: TrackerId;
  /** The summary line; empty when it has none. */
  title: string;
  /** The tracker's status name at fetch time; empty when unknown. */
  status: string;
  /** The issue body as text; empty when it has none. */
  body: string;
  /** The comments, oldest first. */
  comments: IssueComment[];
  /** The parent issue (a Jira epic), when it has one. */
  parent?: {
    /** The parent's ref, e.g. `PROJ-1`. */
    ref: string;
    /** Its summary line; empty when it has none. */
    title: string;
    /** Its web page; null when the tracker has none. */
    url: string | null;
    /** Its body as text; empty when it has none or could not be fetched. */
    body: string;
  };
  /** Files attached to the issue (Jira only); absent when it has none. */
  attachments?: IssueAttachment[];
  /** ISO time the copy was taken. */
  fetchedAt: string;
}

export class IssueFetchError extends Error {}

export async function fetchIssueSnapshot(
  ref: string,
  now: () => Date = () => new Date(),
  tracker: IssueTrackerStrategy = issueTracker({ text: ref }),
): Promise<IssueSnapshot> {
  const issue = await tracker.fetchIssue(ref, undefined, { withParent: true });
  if (!issue) throw new IssueFetchError(`couldn't read ${ref} from ${tracker.label}`);
  return {
    ref: issue.ref,
    url: issue.url ?? tracker.url(issue.ref),
    tracker: tracker.id,
    title: issue.title ?? "",
    status: issue.status ?? "",
    body: issue.description ?? "",
    comments: issue.comments ?? [],
    ...(issue.attachments?.length ? { attachments: issue.attachments } : {}),
    ...(issue.parent && {
      parent: {
        ref: issue.parent.ref,
        title: issue.parent.title ?? "",
        url: issue.parent.url ?? tracker.url(issue.parent.ref),
        body: issue.parent.description ?? "",
      },
    }),
    fetchedAt: now().toISOString(),
  };
}

const COMMENTS = "\n\n## Comments\n";
const PARENT = "\n\n## Parent\n\nParent: ";

export function renderIssueCopy(s: IssueSnapshot): string {
  const head = [
    "---",
    `ref: ${s.ref}`,
    `url: ${s.url ?? ""}`,
    `tracker: ${s.tracker}`,
    `status: ${s.status}`,
    `fetched: ${s.fetchedAt}`,
    "---",
    "",
    `# ${s.title}`,
    "",
    s.body,
  ].join("\n");
  const p = s.parent;
  const parent = p ? `${PARENT}${p.ref} ${p.title}\n${p.url ?? ""}\n\n${p.body}` : "";
  const comments = s.comments
    .map((c) => `\n### ${c.author} · ${c.created ?? ""}\n\n${c.body}\n`)
    .join("");
  // SW-964: listed, not downloaded; the brief otherwise called an attached mockup unavailable.
  const files = s.attachments?.length
    ? `${ATTACHMENTS}${s.attachments
        .map(
          (a) =>
            `- ${a.filename} (${a.size} bytes${a.mimeType ? `, ${a.mimeType}` : ""}) · id ${a.id}`,
        )
        .join("\n")}\n\n${ATTACHMENTS_HOW}`
    : "";
  return `${head}${parent}${files}${COMMENTS}${comments}`;
}

const ATTACHMENTS = "\n\n## Attachments\n\n";
const ATTACHMENTS_HOW =
  "Save them with `werkmeister issue view --attachments <dir>` (from the workspace root).";
const ATTACHMENT_LINE = /^- (.*) \((\d+) bytes(?:, (.*))?\) · id (\S+)$/;

export function parseIssueCopy(text: string): IssueSnapshot | null {
  const m =
    /^---\nref: (.*)\nurl: (.*)\ntracker: (.*)\nstatus: (.*)\nfetched: (.*)\n---\n\n# (.*)\n\n/.exec(
      text,
    );
  if (!m) return null;
  const rest = text.slice(m[0].length);
  // The renderer always writes the Comments heading before the comment blocks; take the final one.
  // ponytail: splits at the last Comments heading; a comment quoting "\n\n## Comments\n" or a "### a · b" line followed by a blank line would mis-split.
  const at = rest.lastIndexOf(COMMENTS);
  if (at < 0) return null;
  const blocks = rest.slice(at + COMMENTS.length);
  const comments: IssueComment[] = [];
  for (const b of blocks.split(/\n(?=### [^\n]* · [^\n]*\n\n)/).filter((x) => x.trim())) {
    const c = /^\n?### (.*) · (.*)\n\n([\s\S]*?)\n?$/.exec(b);
    if (!c) return null;
    comments.push({ author: c[1], ...(c[2] ? { created: c[2] } : {}), body: c[3] });
  }
  let body = rest.slice(0, at);
  // shortcut: like Parent, the last Attachments heading wins; a body quoting it mis-splits.
  const aAt = body.lastIndexOf(ATTACHMENTS);
  const attachments: IssueAttachment[] = [];
  if (aAt >= 0) {
    for (const line of body.slice(aAt + ATTACHMENTS.length).split("\n")) {
      const a = ATTACHMENT_LINE.exec(line);
      if (a)
        attachments.push({ filename: a[1], size: Number(a[2]), mimeType: a[3] ?? "", id: a[4] });
    }
    body = body.slice(0, aAt);
  }
  let parent: IssueSnapshot["parent"];
  // shortcut: like Comments, the last Parent heading wins; a body quoting "\n\n## Parent\n\nParent: " mis-splits.
  const pAt = body.lastIndexOf(PARENT);
  const p =
    pAt < 0 ? null : /^(\S+) (.*)\n(.*)\n\n([\s\S]*)$/.exec(body.slice(pAt + PARENT.length));
  if (p) {
    parent = { ref: p[1], title: p[2], url: p[3] || null, body: p[4] };
    body = body.slice(0, pAt);
  }
  return {
    ref: m[1],
    url: m[2] || null,
    tracker: m[3] as TrackerId,
    status: m[4],
    fetchedAt: m[5],
    title: m[6],
    body,
    comments,
    ...(parent && { parent }),
    ...(attachments.length ? { attachments } : {}),
  };
}

export function writeIssueCopy(root: string, s: IssueSnapshot): void {
  const p = issueCopyPath(root);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, renderIssueCopy(s));
}

/** What the strategies render: the stored copy (when it is `issueId`'s), else a no-copy ref built from `issueId`, else null. */
export function readIssueRef(root: string, issueId: string, project = ""): IssueRef | null {
  let s: IssueSnapshot | null = null;
  try {
    s = parseIssueCopy(fs.readFileSync(issueCopyPath(root), "utf8"));
  } catch {
    /* no copy */
  }
  if (s && s.ref === issueId) {
    const p = s.parent;
    return {
      ref: s.ref,
      url: s.url,
      title: s.title,
      fetchedAt: s.fetchedAt,
      ...(p && { parent: { ref: p.ref, title: p.title, url: p.url } }),
    };
  }
  if (!issueId) return null;
  return {
    ref: issueId,
    url: issueTrackerOrNull({ project, text: issueId })?.url(issueId) ?? null,
    title: "",
    fetchedAt: null,
  };
}
