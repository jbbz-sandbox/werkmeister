/**
 * Direct Jira Cloud REST access via a personal API token: every Jira read and
 * write (status pills, issue cards, refine briefings, status moves).
 *
 * Every export takes the acting project's tracker scope; its credentials are
 * `jiraCredsFor(scope)` (jira_auth.ts). Exports return null when that site has
 * no credentials, and the tracker turns that into `missingJiraAuth`.
 *
 * API v2 on purpose: it returns description/comment bodies as plain
 * wiki-markup strings; v3 returns ADF JSON we'd have to walk.
 *
 * Endpoints used:
 * - `GET /rest/api/3/myself`: verify (`werkmeister infra connect`), and the account `issue assign` writes
 * - `PUT /rest/api/3/issue/<KEY>/assignee`: `issue assign` (SW-1304)
 * - `GET /rest/api/2/issue/<KEY>?fields=…`: issue card, briefing, form prefill
 * - `GET /rest/api/2/search/jql?jql=key in (…)&fields=status`: batch status
 *   lookup (the old `/rest/api/2/search` is removed; use `/search/jql`)
 * - `GET /rest/api/2/issue/createmeta/<PROJECT>/issuetypes`, `POST /rest/api/2/issue`:
 *   `issue create`
 * - `GET`/`POST /rest/api/2/issue/<KEY>/transitions`, `POST …/comment`: status
 *   moves and comments
 * - `POST /rest/api/2/issueLink`: "relates to" and "blocks" links
 * - `PUT /rest/api/2/issue/<KEY>`, `GET /rest/api/2/field`, `GET /rest/agile/1.0/board/<id>/issue`,
 *   `PUT /rest/agile/1.0/issue/rank`: `issue create` places the new issue (SW-1588)
 * - `GET /rest/agile/1.0/board?projectKeyOrId=<KEY>`, `GET …/board/<id>/configuration`:
 *   `project add`'s board and ready-column pick (SW-924), `issue ready`'s column, and
 *   `machine config --check`'s board.ready check (SW-926)
 * - `GET /rest/api/2/project/<KEY>/statuses`: `machine config --check`'s issue_statuses and known_issues checks (SW-926, SW-1557)
 */
import type { TrackerScope } from "./issue_trackers/types.js";
import { type JiraCreds, jiraCredsFor } from "./jira_auth.js";
import { currentLogger } from "./logger.js";
import { noteSlow } from "./metrics.js";

export { isJiraPlaceholder, JIRA_PLACEHOLDERS, type JiraCreds } from "./jira_auth.js";

/** Jira answered with an HTTP error. */
export class JiraRestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "JiraRestError";
  }
}

/** A Jira REST call (path already query-encoded). Throws {@link JiraRestError} on an HTTP error, fetch's own on a network failure. */
async function jiraFetch(
  creds: JiraCreds,
  restPath: string,
  body?: unknown,
  { accept = "application/json", timeoutMs = 10_000, put = false } = {},
): Promise<Response> {
  const method = put ? "PUT" : body === undefined ? "GET" : "POST";
  const start = Date.now();
  let status: number | undefined;
  try {
    const res = await fetch(`${creds.baseUrl}${restPath}`, {
      method,
      headers: {
        Authorization: "Basic " + Buffer.from(`${creds.email}:${creds.token}`).toString("base64"),
        Accept: accept,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = res.status;
    if (!res.ok) {
      // Jira's errorMessages/errors say what it refused (an unknown issue type, a missing field).
      const why = (await res.text().catch(() => "")).trim().slice(0, 500);
      throw new JiraRestError(
        `Jira REST ${restPath} → HTTP ${res.status}${why ? `: ${why}` : ""}`,
        res.status,
      );
    }
    return res;
  } catch (err) {
    // SW-404: never the request headers (they hold the token); err carries Jira's reason, scrubbed like every line.
    currentLogger().error({ err, method, path: restPath, status }, "tracker request failed");
    throw err;
  } finally {
    noteSlow("tracker", Date.now() - start, status !== undefined && status < 400 ? "ok" : "error");
  }
}

/** Who the configured token signs in as; null without usable creds. Throws on HTTP failure. */
export async function jiraMyself(scope: TrackerScope): Promise<{ who: string } | null> {
  const creds = jiraCredsFor(scope);
  return creds && jiraMyselfAs(creds);
}

/** Who *creds* sign in as: `project add` checks a token this way before saving it. Throws on HTTP failure. */
export async function jiraMyselfAs(creds: JiraCreds): Promise<{ who: string }> {
  const r = await jiraFetch(creds, "/rest/api/3/myself");
  const j = (await r.json()) as { emailAddress?: string; displayName?: string };
  return { who: j.emailAddress ?? j.displayName ?? creds.email };
}

/** The signed-in account's id and name (SW-1304); null without usable creds. Throws on HTTP failure. */
export async function jiraAccount(
  scope: TrackerScope,
): Promise<{ accountId: string; displayName: string } | null> {
  const creds = jiraCredsFor(scope);
  if (!creds) return null;
  const j = (await (await jiraFetch(creds, "/rest/api/3/myself")).json()) as {
    accountId?: string;
    displayName?: string;
    emailAddress?: string;
  };
  if (!j.accountId) throw new Error("Jira /myself returned no accountId");
  return { accountId: j.accountId, displayName: j.displayName ?? j.emailAddress ?? j.accountId };
}

/** Set the issue's assignee (204, no body). Null when no credentials are configured; throws when Jira refuses. */
export async function assignIssueRest(
  scope: TrackerScope,
  key: string,
  accountId: string,
): Promise<true | null> {
  const creds = jiraCredsFor(scope);
  if (!creds) return null;
  await jiraFetch(
    creds,
    `/rest/api/3/issue/${encodeURIComponent(key)}/assignee`,
    { accountId },
    { put: true },
  );
  return true;
}

async function jiraGet<T>(creds: JiraCreds, restPath: string): Promise<T> {
  return (await (await jiraFetch(creds, restPath)).json()) as T;
}

/** The v2 issue subset we read. Rich-text fields are plain strings in v2. */
export interface JiraRestIssue {
  key: string;
  fields: {
    summary?: string;
    description?: string | null;
    status?: { name?: string; statusCategory?: { key?: string } };
    labels?: string[];
    issuetype?: { name?: string };
    assignee?: { displayName?: string; accountId?: string } | null;
    comment?: {
      comments?: Array<{ author?: { displayName?: string }; body?: string; created?: string }>;
    };
    parent?: { key?: string; fields?: { summary?: string } } | null;
    attachment?: Array<{ id?: string; filename?: string; size?: number; mimeType?: string }>;
    priority?: { name?: string } | null;
    components?: Array<{ name?: string }>;
    created?: string;
    issuelinks?: Array<{
      type?: { inward?: string; outward?: string };
      inwardIssue?: { key?: string };
      outwardIssue?: { key?: string };
    }>;
  };
  /** With `expand=changelog`; a `Link` item's `to` is the linked key. */
  changelog?: {
    histories?: Array<{ created?: string; items?: Array<{ field?: string; to?: string | null }> }>;
  };
}

const ISSUE_FIELDS =
  "summary,description,status,issuetype,assignee,comment,parent,attachment,priority,components";
/** What placing a new issue reads off the board (issue_placement.ts). */
const OPEN_FIELDS = "summary,description,status,issuetype,comment,priority,components";

/**
 * Fetch one issue (summary/description/status/type/assignee/comments). Null on any failure,
 * with the reason pushed onto *why* (SW-109: a bare null hid why `pr open` skipped a move).
 */
export async function fetchIssueRest(
  scope: TrackerScope,
  key: string,
  why?: string[],
): Promise<JiraRestIssue | null> {
  const creds = jiraCredsFor(scope);
  if (!creds) {
    why?.push("no Jira REST credentials");
    return null;
  }
  try {
    return await jiraGet<JiraRestIssue>(
      creds,
      `/rest/api/2/issue/${encodeURIComponent(key)}?fields=${ISSUE_FIELDS}`,
    );
  } catch (e) {
    why?.push(restFailure(e));
    return null;
  }
}

/**
 * One attachment's bytes. The URL is built on the configured site from the id, never the `content`
 * URL Jira returns, so the token only goes to that host (SW-964). Throws on HTTP/network failure.
 */
export async function fetchJiraAttachment(scope: TrackerScope, id: string): Promise<Uint8Array> {
  const creds = jiraCredsFor(scope);
  if (!creds) throw new Error("no Jira REST credentials");
  const res = await jiraFetch(
    creds,
    `/rest/api/2/attachment/content/${encodeURIComponent(id)}`,
    undefined,
    { accept: "*/*", timeoutMs: 120_000 },
  );
  return new Uint8Array(await res.arrayBuffer());
}

/** jiraFetch's own message, or fetch's network error with its cause (`fetch failed (ECONNRESET)`). */
function restFailure(e: unknown): string {
  const err = e as Error & { cause?: { code?: string; message?: string } };
  if (err.message?.startsWith("Jira REST ")) return err.message;
  const cause = err.cause?.code ?? err.cause?.message;
  return `Jira REST: ${err.message}${cause ? ` (${cause})` : ""}`;
}

/**
 * Batch status lookup: `{ KEY: statusName }`. Null when the REST path is
 * unusable (no creds / request failed); a successful search simply omits keys
 * Jira didn't return.
 */
export async function fetchStatusesRest(
  scope: TrackerScope,
  keys: string[],
): Promise<Record<string, string> | null> {
  if (!keys.length) return {};
  const creds = jiraCredsFor(scope);
  if (!creds) return null;
  const jql = encodeURIComponent(`key in (${keys.join(",")})`);
  try {
    const data = await jiraGet<{
      issues?: Array<{ key?: string; fields?: { status?: { name?: string } } }>;
    }>(creds, `/rest/api/2/search/jql?jql=${jql}&fields=status&maxResults=100`);
    const out: Record<string, string> = {};
    for (const issue of data.issues ?? []) {
      const name = issue.fields?.status?.name;
      if (issue.key && name) out[issue.key.toUpperCase()] = name;
    }
    return out;
  } catch {
    return null;
  }
}

/** What the ready list reads; labels say which machine starts an issue (SW-1577). */
export const READY_FIELDS = "summary,status,labels";

/**
 * The issues a JQL search returns, in its order: the first 100, or with *allPages* every one.
 * Null without creds; throws on HTTP failure.
 */
export async function searchIssuesRest(
  scope: TrackerScope,
  jql: string,
  fields: string,
  allPages = false,
  expand = "",
): Promise<JiraRestIssue[] | null> {
  const creds = jiraCredsFor(scope);
  if (!creds) return null;
  const issues: JiraRestIssue[] = [];
  let next = "";
  do {
    const data = await jiraGet<{ issues?: JiraRestIssue[]; nextPageToken?: string }>(
      creds,
      `/rest/api/2/search/jql?jql=${encodeURIComponent(jql)}&fields=${fields}${expand && `&expand=${expand}`}&maxResults=100${next}`,
    );
    issues.push(...(data.issues ?? []));
    next = data.nextPageToken ? `&nextPageToken=${encodeURIComponent(data.nextPageToken)}` : "";
  } while (allPages && next);
  return issues;
}

/**
 * A board column's issues in board rank (the Agile API's own order). Null
 * without creds; throws on HTTP failure, or naming the board's columns when it has no `column`.
 */
export async function boardColumnRest(
  scope: TrackerScope,
  boardId: string,
  column: string,
): Promise<JiraRestIssue[] | null> {
  const creds = jiraCredsFor(scope);
  if (!creds) return null;
  const columns = await boardColumns(creds, boardId);
  const col = columns.find((c) => c.name?.toLowerCase() === column.toLowerCase());
  if (!col)
    throw new Error(
      `board ${boardId} has no "${column}" column (it has: ${columns.map((c) => c.name).join(", ")})`,
    );
  const ids = (col.statuses ?? []).flatMap((s) => (s.id ? [s.id] : []));
  if (!ids.length) return [];
  return boardIssues(creds, boardId, `status in (${ids.join(",")})`, READY_FIELDS);
}

/** Every open issue on a board, in board rank. Null without creds; throws on HTTP failure. */
export async function boardOpenRest(
  scope: TrackerScope,
  boardId: string,
): Promise<JiraRestIssue[] | null> {
  const creds = jiraCredsFor(scope);
  return creds && boardIssues(creds, boardId, "statusCategory != Done", OPEN_FIELDS);
}

/** The board's issues that match *jql*, every page, in board rank. */
async function boardIssues(
  creds: JiraCreds,
  boardId: string,
  jql: string,
  fields: string,
): Promise<JiraRestIssue[]> {
  const issues: JiraRestIssue[] = [];
  for (;;) {
    const page = await jiraGet<{ issues?: JiraRestIssue[]; total?: number }>(
      creds,
      `/rest/agile/1.0/board/${encodeURIComponent(boardId)}/issue?jql=${encodeURIComponent(jql)}&fields=${fields}&maxResults=100&startAt=${issues.length}`,
    );
    issues.push(...(page.issues ?? []));
    if (!page.issues?.length || issues.length >= (page.total ?? 0)) return issues;
  }
}

/**
 * Rank `key` just below `after`, else just above `before`. Jira can answer 204 without moving it (triage's
 * rank.py), so each try reads the Rank fields back. Null without creds; throws when it did not move.
 */
export async function rankIssueRest(
  scope: TrackerScope,
  key: string,
  { after, before }: { after?: string; before?: string },
): Promise<true | null> {
  const creds = jiraCredsFor(scope);
  if (!creds) return null;
  const fields = await jiraGet<Array<{ id: string; name?: string }>>(creds, "/rest/api/2/field");
  const field = fields.find((f) => f.name === "Rank")?.id;
  if (!field) throw new Error("this Jira site has no Rank field");
  // A LexoRank sorts as text.
  const rank = async (k: string) => {
    const i = await jiraGet<{ fields?: Record<string, unknown> }>(
      creds,
      `/rest/api/2/issue/${encodeURIComponent(k)}?fields=${field}`,
    );
    return String(i.fields?.[field] ?? "");
  };
  for (let t = 1; t <= 4; t++) {
    await jiraFetch(
      creds,
      "/rest/agile/1.0/issue/rank",
      { issues: [key], ...(after ? { rankAfterIssue: after } : { rankBeforeIssue: before }) },
      { put: true },
    );
    const mine = await rank(key);
    if ((!after || (await rank(after)) < mine) && (!before || mine < (await rank(before))))
      return true;
    if (t < 4) await new Promise((r) => setTimeout(r, 500 * t));
  }
  throw new Error(`${key} did not move after 4 tries`);
}

export interface JiraBoard {
  id: string;
  name: string;
  type: string;
}

/** *projectKey*'s boards (the whole site's when blank), on explicit creds: `project add` asks before saving the token. */
export async function jiraBoardsAs(creds: JiraCreds, projectKey: string): Promise<JiraBoard[]> {
  // shortcut: first page of 50 boards only, page on isLast when a project has more.
  const scope = projectKey ? `&projectKeyOrId=${encodeURIComponent(projectKey)}` : "";
  const { values } = await jiraGet<{
    values?: Array<{ id?: number | string; name?: string; type?: string }>;
  }>(creds, `/rest/agile/1.0/board?maxResults=50${scope}`);
  return (values ?? []).flatMap((b) =>
    b.id === undefined ? [] : [{ id: String(b.id), name: b.name ?? "", type: b.type ?? "" }],
  );
}

/** A board's columns, left to right, with the status ids each holds. */
async function boardColumns(
  creds: JiraCreds,
  boardId: string,
): Promise<Array<{ name?: string; statuses?: Array<{ id?: string }> }>> {
  const { columnConfig } = await jiraGet<{
    columnConfig?: { columns?: Array<{ name?: string; statuses?: Array<{ id?: string }> }> };
  }>(creds, `/rest/agile/1.0/board/${encodeURIComponent(boardId)}/configuration`);
  return columnConfig?.columns ?? [];
}

/** A board's column names, left to right. */
export async function jiraBoardColumnsAs(creds: JiraCreds, boardId: string): Promise<string[]> {
  return (await boardColumns(creds, boardId)).flatMap((c) => (c.name ? [c.name] : []));
}

/** The status names *scope*'s project uses, across all its issue types (SW-926). Null without creds; throws on HTTP failure. */
export async function jiraProjectStatusesRest(scope: TrackerScope): Promise<string[] | null> {
  const creds = jiraCredsFor(scope);
  if (!creds || !scope.project) return null;
  const restPath = `/rest/api/2/project/${encodeURIComponent(scope.project)}/statuses`;
  const types = await jiraGet<Array<{ statuses?: Array<{ name?: string }> }>>(creds, restPath);
  // Another shape would read as "no statuses" and flag every configured one.
  if (!Array.isArray(types)) throw new Error(`Jira REST ${restPath}: not a list of issue types`);
  const byLower = new Map<string, string>();
  for (const s of types.flatMap((t) => t.statuses ?? []))
    if (s.name && !byLower.has(s.name.toLowerCase())) byLower.set(s.name.toLowerCase(), s.name);
  return [...byLower.values()];
}

/**
 * Create an issue in `project`. `issueType` is a Jira type name; when the
 * project has no such type (SW has no Bug) it is filed as a Task labelled
 * `fallbackLabel`. Null when no credentials are configured; throws when Jira
 * refuses.
 */
export async function createIssueRest(
  scope: TrackerScope,
  fields: {
    project: string;
    issueType: string;
    fallbackLabel: string;
    summary: string;
    description: string;
  },
): Promise<{ key: string; url: string; issueType: string } | null> {
  const creds = jiraCredsFor(scope);
  if (!creds) return null;
  const project = encodeURIComponent(fields.project);
  const { issueTypes = [] } = await jiraGet<{ issueTypes?: Array<{ name?: string }> }>(
    creds,
    `/rest/api/2/issue/createmeta/${project}/issuetypes`,
  );
  const has = (n: string) => issueTypes.some((t) => t.name?.toLowerCase() === n.toLowerCase());
  const issueType = has(fields.issueType) || !has("Task") ? fields.issueType : "Task";
  const res = await jiraFetch(creds, "/rest/api/2/issue", {
    fields: {
      project: { key: fields.project },
      issuetype: { name: issueType },
      summary: fields.summary,
      description: fields.description,
      ...(issueType === fields.issueType ? {} : { labels: [fields.fallbackLabel] }),
    },
  });
  const { key } = (await res.json()) as { key: string };
  return { key, url: `${creds.baseUrl}/browse/${key}`, issueType };
}

/** Link `from` "relates to" or "blocks" `to`. Null when no credentials are configured; throws when Jira refuses. */
export async function linkIssueRest(
  scope: TrackerScope,
  from: string,
  to: string,
  type: "Relates" | "Blocks",
): Promise<true | null> {
  const creds = jiraCredsFor(scope);
  if (!creds) return null;
  await jiraFetch(creds, "/rest/api/2/issueLink", {
    type: { name: type },
    inwardIssue: { key: from },
    outwardIssue: { key: to },
  });
  return true;
}

/**
 * Move an issue to the status named `status` (case-insensitive, matched on the
 * transition's target status, then its own name), add a comment and/or set its one component. Null
 * when no credentials are configured; throws when
 * Jira refuses or no transition reaches `status`.
 */
export async function updateIssueRest(
  scope: TrackerScope,
  key: string,
  update: { status?: string; comment?: string; component?: string },
): Promise<true | null> {
  const creds = jiraCredsFor(scope);
  if (!creds) return null;
  const path = `/rest/api/2/issue/${encodeURIComponent(key)}`;
  if (update.status) {
    const want = update.status.trim().toLowerCase();
    const { transitions = [] } = await jiraGet<{
      transitions?: Array<{ id: string; name?: string; to?: { name?: string } }>;
    }>(creds, `${path}/transitions`);
    const t =
      transitions.find((x) => x.to?.name?.toLowerCase() === want) ??
      transitions.find((x) => x.name?.toLowerCase() === want);
    if (!t) {
      const names = transitions
        .map((x) => x.to?.name ?? x.name)
        .filter(Boolean)
        .join(", ");
      throw new Error(
        `${key} has no transition to "${update.status}" (available: ${names || "none"})`,
      );
    }
    await jiraFetch(creds, `${path}/transitions`, { transition: { id: t.id } });
  }
  if (update.component)
    await jiraFetch(
      creds,
      path,
      { fields: { components: [{ name: update.component }] } },
      { put: true },
    );
  if (update.comment) await jiraFetch(creds, `${path}/comment`, { body: update.comment });
  return true;
}
