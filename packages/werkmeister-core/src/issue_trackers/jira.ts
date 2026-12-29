/**
 * Jira, over REST with the project's site credentials (jira_auth.ts, docs/issue-trackers.md).
 * A project whose site has no token fails with `missingJiraAuth` (a read returns null with it on
 * `why`, for display callers): there is no MCP fallback.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { jiraCredsFor, missingJiraAuth } from "../jira_auth.js";
import {
  assignIssueRest,
  boardColumnRest,
  boardOpenRest,
  createIssueRest,
  fetchIssueRest,
  fetchJiraAttachment,
  fetchStatusesRest,
  type JiraRestIssue,
  jiraAccount,
  jiraMyself,
  linkIssueRest,
  READY_FIELDS,
  rankIssueRest,
  searchIssuesRest,
  updateIssueRest,
} from "../jira-rest.js";
import { werkmeisterIssuesScope } from "../projects.js";
import type {
  AssignResult,
  Issue,
  IssueAttachment,
  IssueComment,
  IssueKind,
  IssueTrackerStrategy,
  TrackerScope,
} from "./types.js";

const KEY_RE = /[A-Za-z][A-Za-z0-9]+-\d+/;

/** Jira browse URL for a key on *scope*'s site, or null when it has none. */
export function jiraBrowseUrl(key: string, scope: TrackerScope): string | null {
  return scope.site ? `${scope.site}/browse/${key}` : null;
}

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;

const CATEGORIES = ["new", "indeterminate", "done"] as const;
const category = (v: unknown): Issue["statusCategory"] =>
  CATEGORIES.find((c) => c === str(v)?.toLowerCase());

/**
 * Where *a* lands in *dir*: its own base name, never a path out of *dir* (a filename is
 * whatever the uploader typed), prefixed with its id when that name is taken or unusable.
 */
export function attachmentPath(dir: string, a: IssueAttachment): string {
  const { root, base, usable, byId } = attachmentNames(dir, a);
  const named = path.join(root, usable);
  const target = fs.existsSync(named) || usable !== base ? byId : named;
  if (path.dirname(target) !== root) throw new Error(`attachment ${a.id}: unsafe file name`);
  return target;
}

/**
 * Where an earlier run already saved *a*, or null. Only `<id>-name` proves it is this attachment:
 * a bare `name` may be another one with the same file name (SW-1296).
 */
export function savedAttachmentPath(dir: string, a: IssueAttachment): string | null {
  const { root, byId } = attachmentNames(dir, a);
  return path.dirname(byId) === root && fs.existsSync(byId) ? byId : null;
}

function attachmentNames(dir: string, a: IssueAttachment) {
  const root = path.resolve(dir);
  const base = path.basename(a.filename.replaceAll("\\", "/"));
  const usable = base && base !== "." && base !== ".." ? base : "attachment";
  return { root, base, usable, byId: path.join(root, `${a.id}-${usable}`) };
}

const attachmentsOf = (f: JiraRestIssue["fields"]): IssueAttachment[] =>
  (f.attachment ?? []).flatMap((a) =>
    a.id && a.filename
      ? [{ id: a.id, filename: a.filename, size: a.size ?? 0, mimeType: a.mimeType ?? "" }]
      : [],
  );

function fromRest(r: JiraRestIssue, scope: TrackerScope): Issue {
  const f = r.fields ?? {};
  const attachments = attachmentsOf(f);
  const comments: IssueComment[] = (f.comment?.comments ?? []).flatMap((c) => {
    const body = c.body?.trim();
    return body
      ? [
          {
            author: c.author?.displayName ?? "unknown",
            created: c.created,
            body: wikiToMarkdown(body),
          },
        ]
      : [];
  });
  return {
    ref: r.key,
    title: str(f.summary),
    status: str(f.status?.name),
    statusCategory: category(f.status?.statusCategory?.key),
    ...(f.labels ? { labels: f.labels } : {}),
    type: str(f.issuetype?.name),
    assignee: str(f.assignee?.displayName),
    description: f.description ? wikiToMarkdown(String(f.description)) : str(f.description),
    url: jiraBrowseUrl(r.key, scope) ?? undefined,
    comments,
    ...(attachments.length ? { attachments } : {}),
    ...(f.priority?.name ? { priority: f.priority.name } : {}),
    ...(f.components?.length ? { components: f.components.flatMap((c) => c.name ?? []) } : {}),
    ...(f.parent?.key && {
      parent: {
        ref: f.parent.key,
        title: str(f.parent.fields?.summary),
        url: jiraBrowseUrl(f.parent.key, scope) ?? undefined,
      },
    }),
  };
}

/** Wiki markup's specials, escaped inside `{{monospace}}` so `<!--`, `--flag` and `{@link}` stay literal. */
const monoEscape = (code: string) => `{{${code.replace(/([-{}!*_+^~[\]|#])/g, "\\$1")}}}`;

/**
 * Markdown (what agents write, and the issues guide's body templates) as Jira
 * wiki markup, which REST v2 stores verbatim: there `## Ask` is a nested
 * numbered list and `**x**` is not bold. Covers headings, lists, bold, code
 * spans, fenced blocks and links.
 */
// ponytail: line-based, no nesting beyond list indent or tables; prose outside
// code is passed through, so a stray `{x}` or `[x]` can still read as a macro or link.
export function markdownToWiki(md: string): string {
  let fence: string | null = null;
  return md
    .split("\n")
    .map((line) => {
      // No language: Jira warns on names it lacks (`sh`, `text`).
      const f = /^\s*(```|~~~)\s*[\w-]*\s*$/.exec(line);
      if (f && (!fence || f[1] === fence)) {
        fence = fence ? null : f[1];
        return "{code}";
      }
      if (fence) return line;
      const inline = (s: string) =>
        s
          .split(/(`[^`]+`)/)
          .map((p) =>
            p.startsWith("`") && p.length > 1
              ? monoEscape(p.slice(1, -1))
              : p
                  .replace(/\*\*(.+?)\*\*/g, "*$1*")
                  .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "[$1|$2]"),
          )
          .join("");
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) return `h${h[1].length}. ${inline(h[2])}`;
      const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (li) {
        const depth = Math.floor(li[1].replace(/\t/g, "  ").length / 2) + 1;
        return `${(/\d/.test(li[2]) ? "#" : "*").repeat(depth)} ${inline(li[3])}`;
      }
      return inline(line);
    })
    .join("\n");
}

/** A wiki escape (`\-`, `\{`) as its bare character. */
const unescapeWiki = (s: string) => s.replace(/\\([-{}!*_+^~[\]|#()\\])/g, "$1");

/**
 * Jira wiki markup (REST v2's description and comment bodies) as Markdown, so
 * `.werkmeister/issue.md` and `issue view` read cleanly (SW-878): headings,
 * lists, bold, `{{monospace}}`, links and smart links, `{code}` / `{noformat}`
 * blocks, and backslash escapes. The reverse of {@link markdownToWiki}.
 */
// shortcut: line-based like markdownToWiki; tables, colours, panels and quotes pass through as text.
export function wikiToMarkdown(wiki: string): string {
  let fence = false;
  const inline = (s: string) =>
    s
      // An escape (`\}`) never closes a span, and `{{{{x}}}}` (braces shown in code) closes at the last `}}`.
      .split(/(\{\{(?:\\.|[^\\\n])*?\}\}(?!\}))/)
      .map((p) =>
        p.startsWith("{{") && p.endsWith("}}") && p.length > 4
          ? `\`${unescapeWiki(p.slice(2, -2))}\``
          : unescapeWiki(
              p
                .replace(/\[([^|\]\n]+)\|([^|\]\s]+)(?:\|smart-link)?\]/g, (_m, text, url) => {
                  // A smart link's text is its URL; show the key the URL ends in.
                  const key =
                    text === url ? /\/browse\/([A-Z][A-Z0-9]+-\d+)$/.exec(url)?.[1] : null;
                  return `[${key ?? text}](${url})`;
                })
                .replace(/(?<![\\\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, "**$1**"),
            ),
      )
      .join("");
  return wiki
    .split("\n")
    .map((line) => {
      if (/^\s*\{(code|noformat)(:[^}]*)?\}\s*$/.test(line)) {
        fence = !fence;
        return "```";
      }
      if (fence) return line;
      const h = /^h([1-6])\.\s+(.*)$/.exec(line);
      if (h) return `${"#".repeat(Number(h[1]))} ${inline(h[2])}`;
      const li = /^([*#-]+)\s+(.*)$/.exec(line);
      if (li) {
        const indent = "  ".repeat(li[1].length - 1);
        return `${indent}${li[1].endsWith("#") ? "1." : "-"} ${inline(li[2])}`;
      }
      return inline(line);
    })
    .join("\n");
}

/** Werkmeister issues go to GitHub unless `overrides.werkmeister_issues_project` names a Jira project; issues_report.ts names it too. */
const WERKMEISTER_ISSUES_REPO = "jbbz-sandbox/werkmeister";

const ISSUE_TYPES: Record<IssueKind, string> = { bug: "Bug", feature: "Story", task: "Task" };

/** Jira on `scope.site`, narrowed to `scope.project`'s keys when set (SW-104). *projectName* names it in failures. */
export function jiraTracker(scope: TrackerScope, projectName: string): IssueTrackerStrategy {
  const key = scope.project?.toUpperCase();
  const fail = (): never => {
    throw new Error(missingJiraAuth(projectName, scope.site));
  };
  const needCreds = () => jiraCredsFor(scope) ?? fail();
  const noKey = () =>
    `project ${projectName} has no Jira key (tracker.project), so it has no backlog to read; pass --project <name>`;
  return {
    id: "jira",
    label: "Jira",
    refExample: "PROJ-123",
    refPattern: null,
    issueTypes: ISSUE_TYPES,
    // The first LETTERS-DIGITS token wins: the key in every Jira URL shape, and in a branch name.
    parseRef: (text) => KEY_RE.exec(text ?? "")?.[0].toUpperCase() ?? null,
    slug: (ref) => ref.trim().toLowerCase(),
    holds: (ref) => !key || ref.toUpperCase().startsWith(`${key}-`),
    url: (ref) => jiraBrowseUrl(ref, scope),

    // A read: no token is a null with the reason on `why`, so display callers show nothing (commands report it).
    async fetchIssue(ref, why, opts) {
      if (!jiraCredsFor(scope)) {
        why?.push(missingJiraAuth(projectName, scope.site));
        return null;
      }
      const rest = await fetchIssueRest(scope, ref, why);
      if (!rest) return null;
      const issue = fromRest(rest, scope);
      // The `parent` field carries no description; one more GET where it is shown (SW-1014), and a failure keeps key + summary.
      const p =
        opts?.withParent && issue.parent && (await fetchIssueRest(scope, issue.parent.ref))?.fields;
      if (issue.parent && p) {
        issue.parent.title = str(p.summary) ?? issue.parent.title;
        if (p.description) issue.parent.description = wikiToMarkdown(String(p.description));
      }
      return issue;
    },

    // Display only (status pills): no credentials or a failed search shows no statuses.
    async fetchIssues(refs) {
      if (!refs.length) return {};
      const statuses = (await fetchStatusesRest(scope, refs)) ?? {};
      const out: Record<string, Issue> = {};
      for (const [ref, status] of Object.entries(statuses))
        out[ref] = { ref, status, url: jiraBrowseUrl(ref, scope) ?? undefined };
      return out;
    },

    filingGuide(issueId, workspace = "<workspace>") {
      const project = /^([A-Z][A-Z0-9]+)-\d+$/.exec(issueId)?.[1] ?? key;
      const own = werkmeisterIssuesScope();
      const sandboxProject = own?.project;
      const at = (s?: string) => (s ? ` (${s})` : "");
      const site = at(scope.site);
      const command = (key?: string) =>
        `\`werkmeister issue create --project ${key ?? "<KEY>"} --type <type> --title "<title>" --body-file <file> [--relates <issue>] [--component <name>] [--blocks <issue>] [--blocked-by <issue>]\`; ` +
        (issueId ? `pass \`--relates ${issueId}\` for a follow-up from this run; ` : "") +
        "pass `--component`, the subsystem the fix lands in (a name from `repo.components` in the repo's `.werkmeister/services.yaml`), since a guess from the file paths can miss; " +
        "if it fails for want of a Jira API token, hand the person the title, type and body to file";
      const jql = (key: string | undefined, term: string) =>
        `JQL \`${key ? `project = ${key} AND ` : ""}text ~ "${term}"\``;
      const both = (key?: string) => `${jql(key, "<keywords>")}, then ${jql(key, workspace)}`;
      const gh = (term: string) =>
        `\`gh issue list -R ${WERKMEISTER_ISSUES_REPO} --search "${term}" --state all\``;
      const where = `Jira${project ? `, project \`${project}\`` : " — ask the person which project"}${site}`;
      return {
        row: `| app code in a worktree | ${where} | ${command(project)} |`,
        werkmeister: sandboxProject
          ? {
              where: `Jira, project \`${sandboxProject}\`${at(own?.site)}`,
              command: command(sandboxProject),
            }
          : undefined,
        search: `Search first: ${both(project)}: other sessions file from the same review and exercise files, and an issue filed from this workspace names it. If it exists, comment on it instead. (Werkmeister issues: ${sandboxProject ? both(sandboxProject) : `${gh("<keywords>")}, then ${gh(workspace)}`}.)`,
      };
    },

    async createIssue({ project, type, title, body }) {
      const created =
        (await createIssueRest(scope, {
          project,
          issueType: ISSUE_TYPES[type],
          fallbackLabel: type,
          summary: title,
          description: markdownToWiki(body),
        })) ?? fail();
      return { ref: created.key, title, type: created.issueType, url: created.url };
    },

    async linkIssue(ref, to, kind) {
      if (!(await linkIssueRest(scope, ref, to, kind === "blocks" ? "Blocks" : "Relates"))) fail();
    },

    async listOpen(board) {
      return ((await boardOpenRest(scope, board.id)) ?? fail()).map((r) => fromRest(r, scope));
    },

    async rankIssue(ref, slot) {
      if (!(await rankIssueRest(scope, ref, slot))) fail();
    },

    async assignIssue(ref): Promise<AssignResult> {
      const me = (await jiraAccount(scope)) ?? fail();
      const read = async () => {
        const why: string[] = [];
        const rest = await fetchIssueRest(scope, ref, why);
        if (!rest) throw new Error(`could not read ${ref}: ${why.join("; ") || "no answer"}`);
        return rest.fields?.assignee ?? null;
      };
      const held = await read();
      if (held && held.accountId !== me.accountId)
        return { ref, outcome: "kept", assignee: held.displayName ?? held.accountId ?? "someone" };
      if (held) return { ref, outcome: "already", assignee: me.displayName };
      await assignIssueRest(scope, ref, me.accountId);
      // Read the field back: a search for assignee = currentUser() lags the write by seconds.
      if ((await read())?.accountId !== me.accountId)
        throw new Error(`${ref} is not assigned to you after the write`);
      return { ref, outcome: "assigned", assignee: me.displayName };
    },

    async downloadAttachment(attachment, dir) {
      const saved = savedAttachmentPath(dir, attachment);
      if (saved) return saved;
      needCreds();
      const bytes = await fetchJiraAttachment(scope, attachment.id);
      fs.mkdirSync(dir, { recursive: true });
      const target = attachmentPath(dir, attachment);
      fs.writeFileSync(target, bytes, { flag: "wx" });
      return target;
    },

    async listReady(board) {
      if (!board && !key) throw new Error(noKey());
      const issues = board
        ? await boardColumnRest(scope, board.id, board.ready)
        : await searchIssuesRest(
            scope,
            // To Do only: In Progress / In Review are another workspace's, maybe on another machine (SW-1320).
            `project = ${key} AND statusCategory = "To Do" ORDER BY priority DESC, rank ASC`,
            READY_FIELDS,
            true,
          );
      return (issues ?? fail()).map((r) => fromRest(r, scope));
    },

    async searchOpen(terms, opts) {
      if (!key) throw new Error(noKey());
      const quoted = terms.replace(/["\\]/g, "\\$&");
      const issues = await searchIssuesRest(
        scope,
        `project = ${key} ${opts?.closed ? "" : "AND statusCategory != Done "}AND text ~ "${quoted}" ORDER BY updated DESC`,
        // SW-1312: description, to match the files a PR changed.
        "summary,status,description",
      );
      return (issues ?? fail()).map((r) => fromRest(r, scope));
    },

    async listBugLinks() {
      if (!key) throw new Error(noKey());
      const bugs = await searchIssuesRest(
        scope,
        `project = ${key} AND (issuetype = Bug OR labels = bug)`,
        "created,issuelinks",
        true,
        "changelog",
      );
      return (bugs ?? fail()).flatMap((b) => {
        // Oldest first, so a link removed and added again keeps its first time.
        const linked = (b.changelog?.histories ?? [])
          .flatMap((h) =>
            (h.items ?? []).flatMap((i) =>
              i.field === "Link" && i.to && h.created ? [{ to: i.to, at: h.created }] : [],
            ),
          )
          .sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
        return (b.fields.issuelinks ?? []).flatMap((l) => {
          // Jira words a link from the issue it is read on: with an inwardIssue, by the inward name.
          const [says, to] = l.inwardIssue
            ? [l.type?.inward, l.inwardIssue.key]
            : [l.type?.outward, l.outwardIssue?.key];
          if (!to || !["relates to", "is caused by"].includes(says?.toLowerCase() ?? "")) return [];
          // A link made with the bug, or past the changelog the search returns, has no item of its own.
          const at = linked.find((c) => c.to === to)?.at ?? b.fields.created;
          return at ? [{ bug: b.key, to, at }] : [];
        });
      });
    },

    async updateIssue(ref, update) {
      const rest = update.comment ? { ...update, comment: markdownToWiki(update.comment) } : update;
      if ((await updateIssueRest(scope, ref, rest)) === null) fail();
    },

    async checkAuth() {
      const fix = `werkmeister project add ${projectName}`;
      try {
        const me = await jiraMyself(scope);
        if (me) return { ok: true, who: me.who, fix: "" };
        return { ok: false, reason: `no API token for ${scope.site ?? "(no site)"}`, fix };
      } catch (e) {
        return { ok: false, reason: (e as Error).message, fix };
      }
    },
  };
}

// No project: trackerById's, for a label, a ref example and ref parsing only, never a call.
export const jira = jiraTracker({}, "(no project)");
