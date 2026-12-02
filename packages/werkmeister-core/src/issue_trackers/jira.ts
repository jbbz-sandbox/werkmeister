/**
 * Jira. REST first (one HTTP call when the Jira API token is configured, see
 * docs/issue-trackers.md); otherwise a `claude -p` run over the Atlassian MCP
 * the same machine's `claude` has connected.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { loadJira, loadSandboxIssuesProject } from "../global_config.js";
import { harness } from "../harness/index.js";
import {
  assignIssueRest,
  boardColumnRest,
  createIssueRest,
  fetchIssueRest,
  fetchJiraAttachment,
  fetchStatusesRest,
  isJiraPlaceholder,
  type JiraRestIssue,
  jiraAccount,
  jiraMyself,
  linkIssueRest,
  searchIssuesRest,
  updateIssueRest,
} from "../jira-rest.js";
import type {
  AssignResult,
  Issue,
  IssueAttachment,
  IssueComment,
  IssueKind,
  IssueTrackerStrategy,
  IssueUpdate,
  TrackerScope,
} from "./types.js";

const KEY_RE = /[A-Za-z][A-Za-z0-9]+-\d+/;

/** Jira browse URL for a key, or null when `jira.base_url` is unset. */
export function jiraBrowseUrl(key: string): string | null {
  const base = (loadJira().base_url ?? "").trim().replace(/\/+$/, "");
  if (!base || isJiraPlaceholder(base)) return null;
  return `${base.includes("://") ? base : `https://${base}`}/browse/${key}`;
}

/**
 * The Jira site as the Atlassian MCP tools address it: `jira.cloud_id`, else
 * the `jira.base_url` hostname (the tools accept a site URL as cloudId), else null.
 */
export function jiraSiteRef(): string | null {
  const jira = loadJira();
  const id = (jira.cloud_id ?? "").trim();
  if (id) return id;
  const base = (jira.base_url ?? "").trim();
  if (!base || isJiraPlaceholder(base)) return null;
  try {
    return new URL(base.includes("://") ? base : `https://${base}`).hostname || null;
  } catch {
    return null;
  }
}

/** Prompt phrase naming the Jira site for getJiraIssue / searchJiraIssuesUsingJql. */
export function jiraSitePhrase(): string {
  const ref = jiraSiteRef();
  return ref
    ? `(Atlassian cloud id ${ref})`
    : "(find the cloud id with getAccessibleAtlassianResources)";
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

function fromRest(r: JiraRestIssue): Issue {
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
    type: str(f.issuetype?.name),
    assignee: str(f.assignee?.displayName),
    description: f.description ? wikiToMarkdown(String(f.description)) : str(f.description),
    url: jiraBrowseUrl(r.key) ?? undefined,
    comments,
    ...(attachments.length ? { attachments } : {}),
    ...(f.parent?.key && {
      parent: {
        ref: f.parent.key,
        title: str(f.parent.fields?.summary),
        url: jiraBrowseUrl(f.parent.key) ?? undefined,
      },
    }),
  };
}

const READ_ONLY =
  "Do not create, edit, transition, or comment on anything; write no prose outside the tags.";

async function fetchViaMcp(key: string): Promise<Issue | null> {
  const parsed = await harness().askJson(
    "You are a data extractor, not an agent. Do exactly two things and nothing else:\n" +
      `1. Fetch Jira issue ${key} INCLUDING ITS COMMENTS using getJiraIssue ${jiraSitePhrase()} — request ` +
      'fields ["summary","status","issuetype","assignee","description","comment"].\n' +
      "2. Output ONLY a JSON object between <result> and </result> tags with keys " +
      '"title","status","statusCategory" (the status category key: new, indeterminate or done),' +
      ' "type","assignee","description" (strings, "" when unavailable) and ' +
      '"comments" (an array of {"author","created","body"}, oldest first). ' +
      READ_ONLY +
      "\nIf you cannot fetch the issue, output <result>{}</result> and nothing else.",
    { tools: true },
  );
  if (!parsed || !str(parsed.title)) return null;
  const comments = Array.isArray(parsed.comments)
    ? parsed.comments.flatMap((c: unknown) => {
        if (typeof c !== "object" || c === null) return [];
        const r = c as Record<string, unknown>;
        const body = str(r.body);
        return body ? [{ author: str(r.author) ?? "unknown", created: str(r.created), body }] : [];
      })
    : [];
  return {
    ref: key,
    title: str(parsed.title),
    status: str(parsed.status),
    statusCategory: category(parsed.statusCategory),
    type: str(parsed.type),
    assignee: str(parsed.assignee),
    description: str(parsed.description),
    url: jiraBrowseUrl(key) ?? undefined,
    comments,
  };
}

async function statusesViaMcp(keys: string[]): Promise<Record<string, string>> {
  const parsed = await harness().askJson(
    "You are a data extractor, not an agent. Do exactly two things and nothing else:\n" +
      `1. Run searchJiraIssuesUsingJql ${jiraSitePhrase()} with jql ` +
      `'key in (${keys.join(",")})' and fields ["status"].\n` +
      "2. Output ONLY a JSON object between <result> and </result> tags mapping each issue key " +
      'to its status name, e.g. {"PROJ-1234":"In Progress"}. Omit keys you could not fetch. ' +
      READ_ONLY +
      "\nIf the search fails entirely, output <result>{}</result> and nothing else.",
    { tools: true },
  );
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed ?? {})) {
    const status = str(v);
    if (status) out[k.toUpperCase()] = status;
  }
  return out;
}

async function updateViaMcp(key: string, update: IssueUpdate): Promise<void> {
  const steps = [
    update.status &&
      `Transition Jira issue ${key} to the status "${update.status}" with transitionJiraIssue.`,
    update.comment &&
      `Add this comment to Jira issue ${key} with addCommentToJiraIssue, verbatim:\n${update.comment}`,
  ].filter(Boolean);
  const parsed = await harness().askJson(
    `Do exactly this on the Jira site ${jiraSitePhrase()} and nothing else:\n` +
      steps.map((s, i) => `${i + 1}. ${s}`).join("\n") +
      '\nThen output ONLY <result>{"ok":true}</result>, or <result>{"ok":false,"error":"<why>"}</result> ' +
      "when any step failed. Write no prose outside the tags.",
    { tools: true },
  );
  if (parsed?.ok !== true)
    throw new Error(str(parsed?.error) ?? `Could not update ${key} through the Atlassian MCP`);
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

const NO_REST =
  "no Jira REST credentials: set jira.base_url and jira.email in config.yaml, JIRA_API_TOKEN in secrets.env (docs/issue-trackers.md), " +
  "or file it with the Atlassian MCP tools";

const ISSUE_TYPES: Record<IssueKind, string> = { bug: "Bug", feature: "Story", task: "Task" };

/** Jira, narrowed to `scope.project`'s keys when set (SW-104). The site stays the machine's `jira:` block. */
export function jiraTracker(scope: TrackerScope = {}): IssueTrackerStrategy {
  const key = scope.project?.toUpperCase();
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
    url: jiraBrowseUrl,

    async fetchIssue(ref, why, opts) {
      const rest = await fetchIssueRest(ref, why);
      if (rest) {
        const issue = fromRest(rest);
        // The `parent` field carries no description; one more GET where it is shown (SW-1014), and a failure keeps key + summary.
        const p =
          opts?.withParent && issue.parent && (await fetchIssueRest(issue.parent.ref))?.fields;
        if (issue.parent && p) {
          issue.parent.title = str(p.summary) ?? issue.parent.title;
          if (p.description) issue.parent.description = wikiToMarkdown(String(p.description));
        }
        return issue;
      }
      const mcp = await fetchViaMcp(ref);
      if (!mcp) why?.push("the Atlassian MCP fallback returned no issue");
      return mcp;
    },

    async fetchIssues(refs) {
      if (!refs.length) return {};
      const statuses = (await fetchStatusesRest(refs)) ?? (await statusesViaMcp(refs));
      const out: Record<string, Issue> = {};
      for (const [ref, status] of Object.entries(statuses))
        out[ref] = { ref, status, url: jiraBrowseUrl(ref) ?? undefined };
      return out;
    },

    filingGuide(issueId, workspace = "<workspace>") {
      const project = /^([A-Z][A-Z0-9]+)-\d+$/.exec(issueId)?.[1] ?? key;
      const sandboxProject = loadSandboxIssuesProject();
      const rawBase = (loadJira().base_url ?? "").trim().replace(/\/+$/, "");
      const site = isJiraPlaceholder(rawBase) || !rawBase ? "" : ` (${rawBase})`;
      const command = (key?: string) =>
        `\`werkmeister issue create --project ${key ?? "<KEY>"} --type <type> --title "<title>" --body-file <file> [--relates <issue>]\`; ` +
        (issueId ? `pass \`--relates ${issueId}\` for a follow-up from this run; ` : "") +
        "if it fails for want of a Jira API token, the Atlassian MCP tools if connected, otherwise hand the person the title, type and body to file";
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
              where: `Jira, project \`${sandboxProject}\`${site}`,
              command: command(sandboxProject),
            }
          : undefined,
        search: `Search first: ${both(project)}: other sessions file from the same review and exercise files, and an issue filed from this workspace names it. If it exists, comment on it instead. (Werkmeister issues: ${sandboxProject ? both(sandboxProject) : `${gh("<keywords>")}, then ${gh(workspace)}`}.)`,
      };
    },

    async createIssue({ project, type, title, body }) {
      const created = await createIssueRest({
        project,
        issueType: ISSUE_TYPES[type],
        fallbackLabel: type,
        summary: title,
        description: markdownToWiki(body),
      });
      if (!created) throw new Error(NO_REST);
      return { ref: created.key, title, type: created.issueType, url: created.url };
    },

    async linkIssue(ref, to) {
      if (!(await linkIssueRest(ref, to))) throw new Error(NO_REST);
    },

    async assignIssue(ref): Promise<AssignResult> {
      const me = await jiraAccount();
      if (!me) throw new Error(NO_REST);
      const read = async () => {
        const why: string[] = [];
        const rest = await fetchIssueRest(ref, why);
        if (!rest) throw new Error(`could not read ${ref}: ${why.join("; ") || "no answer"}`);
        return rest.fields?.assignee ?? null;
      };
      const held = await read();
      if (held && held.accountId !== me.accountId)
        return { ref, outcome: "kept", assignee: held.displayName ?? held.accountId ?? "someone" };
      if (held) return { ref, outcome: "already", assignee: me.displayName };
      await assignIssueRest(ref, me.accountId);
      // Read the field back: a search for assignee = currentUser() lags the write by seconds.
      if ((await read())?.accountId !== me.accountId)
        throw new Error(`${ref} is not assigned to you after the write`);
      return { ref, outcome: "assigned", assignee: me.displayName };
    },

    async downloadAttachment(attachment, dir) {
      const saved = savedAttachmentPath(dir, attachment);
      if (saved) return saved;
      const bytes = await fetchJiraAttachment(attachment.id);
      fs.mkdirSync(dir, { recursive: true });
      const target = attachmentPath(dir, attachment);
      fs.writeFileSync(target, bytes, { flag: "wx" });
      return target;
    },

    async listReady(board) {
      if (!board && !key) throw new Error("no Jira project in scope");
      const issues = board
        ? await boardColumnRest(board.id, board.ready)
        : await searchIssuesRest(
            // To Do only: In Progress / In Review are another workspace's, maybe on another machine (SW-1320).
            `project = ${key} AND statusCategory = "To Do" ORDER BY priority DESC, rank ASC`,
          );
      if (!issues)
        throw new Error("listing ready work needs Jira REST credentials (docs/issue-trackers.md)");
      return issues.map(fromRest);
    },

    async searchOpen(terms) {
      if (!key) throw new Error("no Jira project in scope");
      const quoted = terms.replace(/["\\]/g, "\\$&");
      const issues = await searchIssuesRest(
        `project = ${key} AND statusCategory != Done AND text ~ "${quoted}" ORDER BY updated DESC`,
        "summary,status,description",
      );
      if (!issues)
        throw new Error("searching issues needs Jira REST credentials (docs/issue-trackers.md)");
      return issues.map(fromRest);
    },

    async updateIssue(ref, update) {
      // The MCP path takes Markdown as-is; only REST v2 needs wiki markup.
      const rest = update.comment ? { ...update, comment: markdownToWiki(update.comment) } : update;
      if ((await updateIssueRest(ref, rest)) === null) await updateViaMcp(ref, update);
    },

    async checkAuth() {
      const fix =
        "set jira.base_url and jira.email in config.yaml, JIRA_API_TOKEN in secrets.env (docs/issue-trackers.md)";
      try {
        const me = await jiraMyself();
        if (me) return { ok: true, who: me.who, fix: "" };
        // No REST creds: fetchIssue still works through the Atlassian MCP, so only placeholder values are a fault.
        const j = loadJira();
        const values = [
          process.env.JIRA_BASE_URL,
          process.env.JIRA_EMAIL,
          process.env.JIRA_API_TOKEN,
          j.base_url,
          j.email,
          j.api_token,
        ];
        return values.some((v) => v && isJiraPlaceholder(String(v)))
          ? { ok: false, reason: "Jira settings still hold the placeholder values", fix }
          : { ok: true, who: "via Atlassian MCP (not checked)", fix: "" };
      } catch (e) {
        return { ok: false, reason: (e as Error).message, fix };
      }
    },
  };
}

export const jira = jiraTracker();
