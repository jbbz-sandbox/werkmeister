/**
 * Direct Jira Cloud REST access via a personal API token — the fast path for
 * data-only Jira reads (status pills, issue cards, refine briefings), replacing
 * multi-second `claude -p` → Atlassian-MCP round-trips with ~200ms HTTP calls.
 *
 * Credentials come from the `jira:` section of ~/.werkmeister/config.yaml (the
 * machine-global single source of truth), overridable per-process via
 * JIRA_BASE_URL / JIRA_EMAIL / JIRA_API_TOKEN. Every export is best-effort and
 * returns null when credentials are absent or a call fails, so callers degrade
 * to the claude-CLI path: the token is an optimization, not a requirement.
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
 * - `POST /rest/api/2/issueLink`: "relates to" links
 */
import { loadJira } from "./global_config.js";
import { currentLogger } from "./logger.js";
import { noteSlow } from "./metrics.js";

export interface JiraCreds {
  baseUrl: string;
  email: string;
  token: string;
}

/** Paste-me values from the config template: "not filled in yet". */
export const JIRA_PLACEHOLDERS = new Set([
  "PASTE_TOKEN_HERE",
  "<your-atlassian-login-email>",
  "https://your-org.atlassian.net",
]);
export const isJiraPlaceholder = (v: string): boolean =>
  JIRA_PLACEHOLDERS.has(v.trim().replace(/\/+$/, ""));

function normalizeCreds(baseUrl: string, email: string, token: string): JiraCreds | null {
  // Linear trailing-slash strip; `/\/+$/` triggers a backtracking lint.
  let trimmed = baseUrl.trim();
  while (trimmed.endsWith("/")) trimmed = trimmed.slice(0, -1);
  if (
    !trimmed ||
    !email ||
    !token ||
    isJiraPlaceholder(trimmed) ||
    isJiraPlaceholder(email) ||
    isJiraPlaceholder(token)
  )
    return null;
  return { baseUrl: trimmed, email, token };
}

/**
 * Resolve Jira credentials: process env first (per-process override), then the
 * `jira:` section of config.yaml with its token from secrets.env (`loadJira`).
 * Re-read per call (two small file reads, dwarfed by the network call) so a
 * token paste/renewal takes effect without a server restart.
 */
export async function jiraCreds(): Promise<JiraCreds | null> {
  const fromEnv = normalizeCreds(
    process.env.JIRA_BASE_URL ?? "",
    process.env.JIRA_EMAIL ?? "",
    process.env.JIRA_API_TOKEN ?? "",
  );
  if (fromEnv) return fromEnv;
  try {
    const jira = loadJira();
    return normalizeCreds(
      String(jira.base_url ?? ""),
      String(jira.email ?? ""),
      String(jira.api_token ?? ""),
    );
  } catch {
    return null;
  }
}

/** A Jira REST call (path already query-encoded). Throws on HTTP/network failure. */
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
      throw new Error(`Jira REST ${restPath} → HTTP ${res.status}${why ? `: ${why}` : ""}`);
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
export async function jiraMyself(): Promise<{ who: string } | null> {
  const creds = await jiraCreds();
  if (!creds) return null;
  const r = await jiraFetch(creds, "/rest/api/3/myself");
  const j = (await r.json()) as { emailAddress?: string; displayName?: string };
  return { who: j.emailAddress ?? j.displayName ?? creds.email };
}

/** The signed-in account's id and name (SW-1304); null without usable creds. Throws on HTTP failure. */
export async function jiraAccount(): Promise<{ accountId: string; displayName: string } | null> {
  const creds = await jiraCreds();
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
export async function assignIssueRest(key: string, accountId: string): Promise<true | null> {
  const creds = await jiraCreds();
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
    issuetype?: { name?: string };
    assignee?: { displayName?: string; accountId?: string } | null;
    comment?: {
      comments?: Array<{ author?: { displayName?: string }; body?: string; created?: string }>;
    };
    parent?: { key?: string; fields?: { summary?: string } } | null;
    attachment?: Array<{ id?: string; filename?: string; size?: number; mimeType?: string }>;
  };
}

const ISSUE_FIELDS = "summary,description,status,issuetype,assignee,comment,parent,attachment";

/**
 * Fetch one issue (summary/description/status/type/assignee/comments). Null on any failure,
 * with the reason pushed onto *why* (SW-109: a bare null hid why `pr open` skipped a move).
 */
export async function fetchIssueRest(key: string, why?: string[]): Promise<JiraRestIssue | null> {
  const creds = await jiraCreds();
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
export async function fetchJiraAttachment(id: string): Promise<Uint8Array> {
  const creds = await jiraCreds();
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
 * Batch status lookup: `{ KEY: statusName }`. Returns null when the REST path
 * is unusable (no creds / request failed) so the caller falls back to claude;
 * a successful search simply omits keys Jira didn't return.
 */
export async function fetchStatusesRest(keys: string[]): Promise<Record<string, string> | null> {
  if (!keys.length) return {};
  const creds = await jiraCreds();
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

// ponytail: one page of 100; paginate when a project or board column holds more.
const READY_PAGE = "fields=summary,status&maxResults=100";

/** The issues a JQL search returns, in its order. Null without creds; throws on HTTP failure. */
export async function searchIssuesRest(
  jql: string,
  // SW-1312: `issue search` also reads description, to match the files a PR changed.
  fields = "summary,status",
): Promise<JiraRestIssue[] | null> {
  const creds = await jiraCreds();
  if (!creds) return null;
  const data = await jiraGet<{ issues?: JiraRestIssue[] }>(
    creds,
    `/rest/api/2/search/jql?jql=${encodeURIComponent(jql)}&fields=${fields}&maxResults=100`,
  );
  return data.issues ?? [];
}

/**
 * A board column's issues in board rank (the Agile API's own order). Null
 * without creds; throws on HTTP failure, or naming the board's columns when it has no `column`.
 */
export async function boardColumnRest(
  boardId: string,
  column: string,
): Promise<JiraRestIssue[] | null> {
  const creds = await jiraCreds();
  if (!creds) return null;
  const board = encodeURIComponent(boardId);
  const { columnConfig } = await jiraGet<{
    columnConfig?: { columns?: Array<{ name?: string; statuses?: Array<{ id?: string }> }> };
  }>(creds, `/rest/agile/1.0/board/${board}/configuration`);
  const columns = columnConfig?.columns ?? [];
  const col = columns.find((c) => c.name?.toLowerCase() === column.toLowerCase());
  if (!col)
    throw new Error(
      `board ${boardId} has no "${column}" column (it has: ${columns.map((c) => c.name).join(", ")})`,
    );
  const ids = (col.statuses ?? []).flatMap((s) => (s.id ? [s.id] : []));
  if (!ids.length) return [];
  const jql = encodeURIComponent(`status in (${ids.join(",")})`);
  const data = await jiraGet<{ issues?: JiraRestIssue[] }>(
    creds,
    `/rest/agile/1.0/board/${board}/issue?jql=${jql}&${READY_PAGE}`,
  );
  return data.issues ?? [];
}

/**
 * Create an issue in `project`. `issueType` is a Jira type name; when the
 * project has no such type (SW has no Bug) it is filed as a Task labelled
 * `fallbackLabel`. Null when no credentials are configured; throws when Jira
 * refuses.
 */
export async function createIssueRest(fields: {
  project: string;
  issueType: string;
  fallbackLabel: string;
  summary: string;
  description: string;
}): Promise<{ key: string; url: string; issueType: string } | null> {
  const creds = await jiraCreds();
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

/** Link `from` "relates to" `to`. Null when no credentials are configured; throws when Jira refuses. */
export async function linkIssueRest(from: string, to: string): Promise<true | null> {
  const creds = await jiraCreds();
  if (!creds) return null;
  await jiraFetch(creds, "/rest/api/2/issueLink", {
    type: { name: "Relates" },
    inwardIssue: { key: from },
    outwardIssue: { key: to },
  });
  return true;
}

/**
 * Move an issue to the status named `status` (case-insensitive, matched on the
 * transition's target status, then its own name) and/or add a comment. Null
 * when no credentials are configured, so the caller can fall back; throws when
 * Jira refuses or no transition reaches `status`.
 */
export async function updateIssueRest(
  key: string,
  update: { status?: string; comment?: string },
): Promise<true | null> {
  const creds = await jiraCreds();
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
  if (update.comment) await jiraFetch(creds, `${path}/comment`, { body: update.comment });
  return true;
}
