/**
 * GitHub issues, through the `gh` CLI. Issues are per repo, so a ref is
 * `owner/repo#12`; a bare `repo#12` takes the project's `tracker.org`, else the owner of
 * that repo's clone's origin.
 * GitHub has only open and closed, so a status other than those two becomes a
 * label on the issue, created first since `gh issue edit --add-label` won't (#156).
 * A `status:` label replaces the issue's other `status:` labels, so one is present (SW-27).
 */

import { runAsync } from "../proc.js";
import { registryRepoSlugs, repoSlug } from "../repo_origin.js";
import { childEnv, ghBin } from "../tool_bins.js";
import type { AssignResult, Issue, IssueTrackerStrategy, TrackerScope } from "./types.js";

/** `repo#12` or `owner/repo#12`. */
export const GITHUB_ISSUE_PATTERN = "^([A-Za-z0-9_.-]+/)?[A-Za-z0-9_.-]+#[0-9]+$";

const FULL_RE = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/;
const CLOSED = new Set(["closed", "close", "done", "completed"]);
const NOT_PLANNED = new Set(["not planned", "abandoned"]);
const STATUS_PREFIX = "status:";
const OPEN = new Set(["open", "reopen", "reopened"]);
// Fixed, or `--force` would give the status label a random color on every update.
const STATUS_LABEL_COLOR = "1D76DB";

/** `repo#12` → `<org>/repo#12`, or the repo's own origin without *org*; an issue URL → `owner/repo#12`; else unchanged. */
export function normalizeGithubIssue(ref: string, org?: string): string {
  const text = ref.trim();
  const url = /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/.exec(text);
  if (url) return `${url[1]}#${url[2]}`;
  const bare = /^([^/#]+)#(\d+)$/.exec(text);
  if (!bare) return text;
  const slug = org ? `${org}/${bare[1]}` : repoSlug(bare[1]);
  return slug ? `${slug}#${bare[2]}` : text;
}

/** The scope's repos, else the registry repos (by their clones' origins) that `scope.org` owns, else all of them. */
export function githubIssueRepos(scope: TrackerScope = {}): string[] {
  if (scope.repos?.length) return [...scope.repos].sort();
  const owner = scope.org?.toLowerCase();
  return registryRepoSlugs().filter((s) => !owner || s.toLowerCase().startsWith(`${owner}/`));
}

function split(ref: string): [string, string] {
  const m = FULL_RE.exec(ref);
  if (!m) throw new Error(`"${ref}" is not a GitHub issue (owner/repo#n)`);
  return [m[1], m[2]];
}

export { ghBin };

/** `gh` with its stdout; throws with gh's own message on a non-zero exit. */
async function gh(args: string[]): Promise<string> {
  const r = await runAsync([ghBin(), ...args], { capture: true, env: childEnv(), timeout: 30 });
  if (r.status !== 0)
    throw new Error(r.stderr.trim() || `gh ${args[0]} ${args[1]} exited ${r.status}`);
  return r.stdout;
}

type GhIssue = {
  title?: string;
  state?: string;
  body?: string;
  url?: string;
  labels?: { name: string }[];
  assignees?: { login: string }[];
  comments?: { author?: { login?: string }; createdAt?: string; body?: string }[];
};

const titleCase = (s?: string) => (s ? s[0] + s.slice(1).toLowerCase() : undefined);

function fromGh(ref: string, i: GhIssue): Issue {
  return {
    ref,
    title: i.title?.trim() || undefined,
    status: titleCase(i.state),
    ...(i.state?.toUpperCase() === "CLOSED" ? { statusCategory: "done" as const } : {}),
    labels: i.labels?.map((l) => l.name),
    type: i.labels?.map((l) => l.name).join(", ") || undefined,
    assignee: i.assignees?.map((a) => a.login).join(", ") || undefined,
    description: i.body?.trim() || undefined,
    url: i.url,
    comments: (i.comments ?? []).flatMap((c) => {
      const body = c.body?.trim();
      return body ? [{ author: c.author?.login ?? "unknown", created: c.createdAt, body }] : [];
    }),
  };
}

async function view(ref: string, fields: string, why?: string[]): Promise<Issue | null> {
  try {
    const [repo, n] = split(ref);
    return fromGh(
      ref,
      JSON.parse(await gh(["issue", "view", n, "-R", repo, "--json", fields])) as GhIssue,
    );
  } catch (e) {
    why?.push((e as Error).message);
    return null;
  }
}

/** GitHub issues, narrowed to `scope.org` (and `scope.repos` when listed) when set (SW-104). */
export function githubTracker(scope: TrackerScope = {}): IssueTrackerStrategy {
  const org = scope.org || undefined;
  const repos = scope.repos?.map((r) => r.toLowerCase());
  return {
    id: "github",
    label: "GitHub",
    refExample: "owner/repo#12",
    refPattern: GITHUB_ISSUE_PATTERN,
    parseRef(text) {
      const ref = normalizeGithubIssue(text ?? "", org);
      if (FULL_RE.test(ref)) return ref;
      // Inside longer text (a PR body's `Refs: acme/api#12`, an issue URL): the first full ref.
      const url = /github\.com\/([^/\s]+\/[^/\s]+)\/issues\/(\d+)/.exec(ref);
      if (url) return `${url[1]}#${url[2]}`;
      return /[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#\d+/.exec(ref)?.[0] ?? null;
    },
    slug: (ref) =>
      (ref.split("/").pop() ?? "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, ""),
    holds(ref) {
      const repo = FULL_RE.exec(ref)?.[1].toLowerCase();
      if (!repo) return false;
      if (repos?.length) return repos.includes(repo);
      return !org || repo.startsWith(`${org.toLowerCase()}/`);
    },
    url(ref) {
      const m = FULL_RE.exec(ref);
      return m ? `https://github.com/${m[1]}/issues/${m[2]}` : null;
    },

    fetchIssue: (ref, why) => view(ref, "title,state,body,url,labels,assignees,comments", why),

    // ponytail: one `gh issue view` per ref; a GraphQL batch when a dashboard shows dozens.
    async fetchIssues(refs) {
      const issues = await Promise.all(refs.map((r) => view(r, "title,state,url")));
      return Object.fromEntries(
        issues.filter((i): i is Issue => i !== null).map((i) => [i.ref, i]),
      );
    },

    filingGuide(_issueId, workspace = "<workspace>") {
      const repos = githubIssueRepos(scope);
      const where = repos.length
        ? `the GitHub issues of the repo it belongs to — one of ${repos.map((r) => `\`${r}\``).join(", ")}`
        : "that repo's GitHub issues — find it with `git -C <worktree path> remote get-url origin` (<worktree path> is `code/<worktree>`, or `<worktree>` in a workspace created before the `code/` folder)";
      return {
        row: `| app code in a worktree | ${where} | \`gh issue create -R <owner>/<repo> --label <label>\` |`,
        search: `Search first: \`gh issue list -R <owner>/<repo> --search "<keywords>" --state all\`, then the same with \`--search "${workspace}"\`: other sessions file from the same review and exercise files, and an issue filed from this workspace names it. If it exists, comment on it instead.`,
      };
    },

    async listReady(board) {
      if (board) {
        // A board belongs to one owner: the project's tracker.org says which.
        const owner = org;
        if (!owner)
          throw new Error("a GitHub board needs `tracker.org` on its project in config.yaml");
        // ponytail: one page of 200; paginate when a board's ready column holds more.
        let out: string;
        try {
          out = await gh([
            "project",
            "item-list",
            board.id,
            "--owner",
            owner,
            "--format",
            "json",
            "--limit",
            "200",
            "--query",
            `status:"${board.ready}"`,
          ]);
        } catch (e) {
          throw new Error(
            `${(e as Error).message} (boards need the read:project scope: gh auth refresh -s read:project)`,
          );
        }
        const { items = [] } = JSON.parse(out) as {
          items?: Array<{
            status?: string;
            labels?: string[];
            content?: {
              type?: string;
              number?: number;
              repository?: string;
              title?: string;
              url?: string;
            };
          }>;
        };
        // Order as returned: the board's own. --query already filters; the check also drops PRs and drafts.
        // Labels kept (SW-1323): a claim adds `status: in progress` but leaves the card in this column.
        return items.flatMap(({ status, labels = [], content: c }) =>
          c?.type === "Issue" && status?.toLowerCase() === board.ready.toLowerCase()
            ? [{ ref: `${c.repository}#${c.number}`, title: c.title, status, labels, url: c.url }]
            : [],
        );
      }
      const scoped = githubIssueRepos(scope);
      if (!scoped.length) throw new Error("no repos in scope");
      const lists = await Promise.all(
        scoped.map(async (repo) => {
          const list = JSON.parse(
            await gh([
              "issue",
              "list",
              "-R",
              repo,
              "--state",
              "open",
              "--limit",
              "100",
              "--json",
              "number,title,url,labels",
              "--search",
              "sort:created-asc",
            ]),
          ) as Array<GhIssue & { number: number }>;
          return list.map((i) => fromGh(`${repo}#${i.number}`, { ...i, state: "OPEN" }));
        }),
      );
      return lists.flat();
    },

    async searchOpen(terms) {
      const scoped = githubIssueRepos(scope);
      if (!scoped.length) throw new Error("no repos in scope");
      const lists = await Promise.all(
        scoped.map(async (repo) => {
          const list = JSON.parse(
            await gh([
              "issue",
              "list",
              "-R",
              repo,
              "--state",
              "open",
              "--limit",
              "30",
              "--json",
              "number,title,url,labels,body",
              "--search",
              terms,
            ]),
          ) as Array<GhIssue & { number: number }>;
          return list.map((i) => fromGh(`${repo}#${i.number}`, { ...i, state: "OPEN" }));
        }),
      );
      return lists.flat();
    },

    async assignIssue(ref): Promise<AssignResult> {
      const [repo, n] = split(ref);
      const me = (await gh(["api", "user", "--jq", ".login"])).trim();
      const read = async () => {
        const why: string[] = [];
        const issue = await view(ref, "assignees", why);
        if (!issue) throw new Error(`could not read ${ref}: ${why.join("; ") || "gh failed"}`);
        return issue.assignee?.split(", ") ?? [];
      };
      const held = await read();
      if (held.includes(me)) return { ref, outcome: "already", assignee: me };
      if (held.length) return { ref, outcome: "kept", assignee: held.join(", ") };
      await gh(["issue", "edit", n, "-R", repo, "--add-assignee", me]);
      // Read it back: the write is only believed once the issue says so.
      if (!(await read()).includes(me))
        throw new Error(`${ref} is not assigned to you after the write`);
      return { ref, outcome: "assigned", assignee: me };
    },

    async updateIssue(ref, update) {
      const [repo, n] = split(ref);
      const status = update.status?.trim();
      if (status) {
        const s = status.toLowerCase();
        if (CLOSED.has(s)) await gh(["issue", "close", n, "-R", repo, "--reason", "completed"]);
        else if (NOT_PLANNED.has(s))
          await gh(["issue", "close", n, "-R", repo, "--reason", "not planned"]);
        else if (OPEN.has(s)) {
          // Back in the queue (SW-1320): no `status:` label left, so a no-board ready list shows it again.
          const why: string[] = [];
          const now = await view(ref, "labels,state", why);
          if (!now) throw new Error(`could not read ${ref}: ${why.join("; ") || "gh failed"}`);
          const stale = (now.labels ?? []).filter((l) => l.toLowerCase().startsWith(STATUS_PREFIX));
          if (stale.length)
            await gh(["issue", "edit", n, "-R", repo, "--remove-label", stale.join(",")]);
          if (now.statusCategory === "done") await gh(["issue", "reopen", n, "-R", repo]);
        } else {
          const stale = s.startsWith(STATUS_PREFIX)
            ? ((await view(ref, "labels"))?.labels ?? []).filter(
                (l) => l.toLowerCase().startsWith(STATUS_PREFIX) && l.toLowerCase() !== s,
              )
            : [];
          await gh([
            "label",
            "create",
            status,
            "-R",
            repo,
            "--color",
            STATUS_LABEL_COLOR,
            "--force",
          ]);
          await gh([
            "issue",
            "edit",
            n,
            "-R",
            repo,
            "--add-label",
            status,
            ...(stale.length ? ["--remove-label", stale.join(",")] : []),
          ]);
        }
      }
      if (update.comment) await gh(["issue", "comment", n, "-R", repo, "--body", update.comment]);
    },

    async checkAuth() {
      const run = (args: string[]) =>
        runAsync([ghBin(), ...args], { capture: true, env: childEnv(), timeout: 15 }).catch(
          () => null,
        );
      const s = await run(["auth", "status", "--hostname", "github.com"]);
      if (s?.status !== 0) return { ok: false, reason: "not signed in", fix: "gh auth login" };
      const who = /account (\S+)/.exec(`${s.stdout}${s.stderr}`)?.[1];
      for (const repo of githubIssueRepos(scope)) {
        const v = await run(["repo", "view", repo, "--json", "name"]);
        if (v?.status !== 0)
          return {
            ok: false,
            ...(who ? { who } : {}),
            reason: `can't read ${repo}`,
            fix: "gh auth refresh -s repo",
          };
      }
      return { ok: true, ...(who ? { who } : {}), fix: "" };
    },
  };
}

export const github = githubTracker();
