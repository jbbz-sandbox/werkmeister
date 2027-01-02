/**
 * A PR's review threads: reading them from GitHub, the line that names the
 * unresolved ones, and `werkmeister pr thread`, which replies and resolves.
 */

import { originSlug } from "./machine_setup.js";
import { type Deps, defaultDeps } from "./pr_deps.js";
import { OWN_FOOTER } from "./pr_hold.js";
import {
  isOwnBranch,
  ownBranch,
  ownWorktree,
  type PrFile,
  readPrFiles,
  reviewAsks,
  statusOf,
  strayFile,
  writePrFields,
} from "./pr_state.js";
import { repoRel } from "./workspace_layout.js";

/** One review thread on a PR, with its first comment's link and diff hunk. */
export interface ReviewThread {
  /** The thread's GraphQL node id (`PRRT_…`). */
  id: string;
  /** True once someone resolved it. */
  isResolved: boolean;
  /** True when a later push changed the lines it points at. */
  isOutdated: boolean;
  /** False when the reading token can't resolve it (a missing scope); absent in older reads. */
  viewerCanResolve?: boolean;
  /** The repo-relative file it is on. */
  path: string;
  /** The first comment's URL. */
  url: string;
  /** The first comment's diff hunk; its last line is the line commented on. */
  diffHunk: string;
}

// SW-1458: main's ruleset requires every review thread resolved before the queue takes a PR.
const THREADS_QUERY =
  "query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){state headRefOid headRefName isCrossRepository reviewThreads(first:100){nodes{id isResolved isOutdated viewerCanResolve path comments(first:1){nodes{url diffHunk}}}}}}}";

/** *url*'s `owner/name` and PR number, or null when it is not a PR URL. */
function prOfUrl(url: string): { repo: string; n: number } | null {
  const m = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
  return m ? { repo: m[1] as string, n: Number(m[2]) } : null;
}

/** The PR's review threads and head, or gh's error (a failed or unparsable read). */
// shortcut: the first 100 threads; a PR with more reads as unread, page it if one ever shows up.
export async function reviewThreads(
  url: string,
  deps: Pick<Deps, "run">,
): Promise<
  { state: string; head: string; branch: string; fork: boolean; threads: ReviewThread[] } | string
> {
  const pr = prOfUrl(url);
  if (!pr) return `not a GitHub PR URL: ${url}`;
  const [o, r] = pr.repo.split("/") as [string, string];
  const res = await deps.run("gh", [
    "api",
    "graphql",
    "-F",
    `n=${pr.n}`,
    "-f",
    `o=${o}`,
    "-f",
    `r=${r}`,
    "-f",
    `query=${THREADS_QUERY}`,
  ]);
  if (res.code !== 0) return res.stderr.trim() || `gh exit ${res.code}`;
  try {
    const p = JSON.parse(res.stdout).data.repository.pullRequest;
    const nodes = p.reviewThreads.nodes as Array<{
      id: string;
      isResolved: boolean;
      isOutdated: boolean;
      viewerCanResolve?: boolean;
      path: string;
      comments: { nodes: Array<{ url?: string; diffHunk?: string }> };
    }>;
    if (nodes.length >= 100) return "100 or more review threads; resolve them on GitHub";
    return {
      state: String(p.state ?? ""),
      head: String(p.headRefOid ?? ""),
      branch: String(p.headRefName ?? ""),
      fork: Boolean(p.isCrossRepository),
      threads: nodes.map((t) => ({
        id: t.id,
        isResolved: t.isResolved,
        isOutdated: t.isOutdated,
        viewerCanResolve: t.viewerCanResolve,
        path: t.path,
        url: t.comments.nodes[0]?.url ?? url,
        diffHunk: t.comments.nodes[0]?.diffHunk ?? "",
      })),
    };
  } catch {
    return `unreadable reply: ${res.stdout.slice(0, 200)}`;
  }
}

/** The blocker line for *threads*' unresolved ones, or null when every one is resolved. */
export function unresolvedLine(threads: ReviewThread[]): string | null {
  const open = threads.filter((t) => !t.isResolved);
  return open.length
    ? `${open.length} unresolved review threads: ${open.map((t) => t.url).join(", ")}`
    : null;
}

/** `pr status` / `pr open`'s line naming *f*'s PR's unresolved threads; none when all are resolved. */
export async function threadLines(f: PrFile, deps: Pick<Deps, "run">): Promise<string[]> {
  const read = await reviewThreads(String(f.fm["url"] ?? ""), deps);
  if (typeof read === "string") return [`${f.stem}: review threads unread — ${read}`];
  const line = unresolvedLine(read.threads);
  return line ? [`${f.stem}: ${line}`] : [];
}

/** What the session decided about a thread: `ask` leaves it open for the person. */
export type ThreadVerdict =
  | { fixed: string }
  | { declined: string }
  | { outdated: string }
  | { ask: string };

const SCOPE_HINT = (repo: string) =>
  `your gh token can't resolve review threads: a classic token needs the repo scope (gh auth refresh -s repo); a fine-grained one needs Pull requests: Read and write on ${repo}`;
const FORBIDDEN = /FORBIDDEN|Resource not accessible|must have push access/i;

/**
 * `werkmeister pr thread`: reply to one review thread on this workspace's open PR in *only*'s
 * worktree, then resolve it, or (`ask`) leave it open and list it in `review_asks:` for `/check-in`.
 * Reaches only that PR's own threads; an outdated verdict is refused while the commented line is still there.
 */
export async function threadVerdict(
  ws: string,
  only: string | undefined,
  id: string,
  verdict: ThreadVerdict,
  given: Pick<Deps, "run"> = defaultDeps(),
): Promise<{ ok: boolean; lines: string[] }> {
  const refuse = (why: string) => ({ ok: false, lines: [`refused: ${why}`] });
  const all = readPrFiles(ws);
  const files = all.filter(
    (f) => (!only || f.stem === only || f.dir === only) && statusOf(f) === "open" && f.fm["url"],
  );
  if (files.length !== 1)
    return refuse(
      files.length
        ? `${files.length} open PRs; name the worktree: werkmeister pr thread <repo> ${id} …`
        : `no open PR${only ? ` for ${only}` : ""} (a PR file with status: open and a url)`,
    );
  const f = files[0] as PrFile;
  const url = String(f.fm["url"]);
  if (!/^PRRT_[A-Za-z0-9_-]+$/.test(id)) return refuse(`${id} is not a review thread id (PRRT_…)`);
  if (!Object.values(verdict)[0]?.trim()) return refuse("the verdict needs its text");
  const stray = strayFile(ws, f);
  if (stray) return refuse(stray);
  // Read with the check, so a folder swapped during the calls below can't change it.
  const own = ownBranch(ws);
  const deps = ownWorktree(ws, f.dir, given.run);
  if ("why" in deps)
    return refuse(
      deps.unset ? deps.why : `${f.dir} is not one of this workspace's worktrees (${deps.why})`,
    );
  const { dir } = deps;
  // The PR file is agent-editable, so its url: is checked: a PR on this worktree's origin, as the gate's repo row does.
  const origin = await deps.run("git", ["-C", dir, "remote", "get-url", "origin"]);
  const slug = origin.code === 0 ? originSlug(origin.stdout) : null;
  if (!slug || slug.toLowerCase() !== prOfUrl(url)?.repo.toLowerCase())
    return refuse(`${url} is not a PR on ${f.dir}'s origin (${slug ?? "origin unreadable"})`);
  const read = await reviewThreads(url, deps);
  if (typeof read === "string") return refuse(`review threads unread: ${read}`);
  // ...and from the workspace's own branch: a fork can have one of the same name (SW-1733).
  const ours =
    read.branch === String(f.fm["branch"] ?? "") &&
    isOwnBranch(read.branch, own, all) &&
    !read.fork;
  if (!ours)
    return refuse(
      `${url} is on ${read.fork ? "a fork's " : ""}${read.branch || "no branch"}, not this workspace's own ${own} branch`,
    );
  const t = read.threads.find((x) => x.id === id);
  if (!t) return refuse(`${id} is not a review thread on ${url}`);
  if (t.isResolved) return refuse(`${t.url} is already resolved`);
  // Checked before the reply, so a retry after `gh auth refresh` doesn't post it twice.
  if (t.viewerCanResolve === false && !("ask" in verdict))
    return refuse(SCOPE_HINT(String(f.fm["repo"] ?? "")));
  if ("fixed" in verdict || "outdated" in verdict) {
    // A head someone else pushed isn't local: git show would then fail as if the file were gone.
    const has = await deps.run("git", ["-C", dir, "cat-file", "-e", `${read.head}^{commit}`]);
    if (has.code !== 0)
      return refuse(
        `the PR head ${read.head.slice(0, 7)} is not in ${repoRel(ws, f.dir)}: git -C ${repoRel(ws, f.dir)} fetch origin ${read.branch}, then run this again`,
      );
  }

  let body: string;
  if ("fixed" in verdict) {
    const sha = verdict.fixed.trim();
    if (!/^[0-9a-f]{7,40}$/.test(sha)) return refuse(`${sha} is not a commit SHA`);
    const isOn = async (head: string) =>
      (await deps.run("git", ["-C", dir, "merge-base", "--is-ancestor", sha, head])).code === 0;
    // SW-1798: for a few seconds after a push GitHub's API still gives the old head; origin has the new one.
    const pushed = async () => {
      const ref = `refs/heads/${read.branch}`;
      const r = await deps.run("git", ["-C", dir, "ls-remote", "origin", ref]);
      const head = r.stdout.split(/\s/)[0] ?? "";
      return r.code === 0 && /^[0-9a-f]{40,64}$/.test(head) && (await isOn(head));
    };
    // A merged or closed PR's head never moves again, so a later push is not on the PR.
    const open = read.state === "OPEN";
    if (!(await isOn(read.head)) && !(open && (await pushed())))
      return refuse(
        `${sha} is not on the PR head ${read.head.slice(0, 7)}: ${
          open
            ? "push the fix first"
            : `the PR is ${read.state.toLowerCase()}, so it can't get there`
        }`,
      );
    body = `Fixed in ${sha}.`;
  } else if ("outdated" in verdict) {
    if (!t.isOutdated) return refuse(`${t.url} is not outdated: use --fixed or --declined`);
    // The re-check: the line the comment pointed at must be gone from the file at the PR head.
    const line = (t.diffHunk.split("\n").at(-1) ?? "").replace(/^[+ ]/, "").trim();
    const file = await deps.run("git", ["-C", dir, "show", `${read.head}:${t.path}`]);
    if (file.code === 0 && (!line || file.stdout.includes(line)))
      return refuse(`the line ${t.url} points at is still in ${t.path}: use --fixed or --declined`);
    body = `Outdated: ${verdict.outdated.trim()}`;
  } else
    body =
      "declined" in verdict ? `Not changing this: ${verdict.declined.trim()}` : verdict.ask.trim();

  const footer = `\n\n🤖 ${OWN_FOOTER}(https://claude.com/claude-code) via werkmeister pr thread`;
  const reply = await deps.run("gh", [
    "api",
    "graphql",
    "-f",
    `id=${id}`,
    "-f",
    `b=${body}${footer}`,
    "-f",
    "query=mutation($id:ID!,$b:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$b}){comment{url}}}",
  ]);
  const failed = (step: string, r: { stderr: string; stdout: string }) => {
    const err = (r.stderr || r.stdout).trim();
    return {
      ok: false,
      lines: [
        `${f.stem}: ${step} failed: ${err}`,
        ...(FORBIDDEN.test(err) ? [SCOPE_HINT(String(f.fm["repo"] ?? ""))] : []),
      ],
    };
  };
  if (reply.code !== 0) return failed("reply", reply);
  if ("ask" in verdict) {
    const kept = reviewAsks(f).filter((a) => a.id !== id);
    const text = verdict.ask.trim().replace(/\s+/g, " ");
    const asks = [...kept, { id, url: t.url, text }];
    const swapped = strayFile(ws, f);
    if (swapped)
      return {
        ok: false,
        lines: [`${f.stem}: asked on ${t.url}, but not listed for /check-in: ${swapped}`],
      };
    writePrFields(f, { review_asks: asks.map((a) => `${a.id} ${a.url} ${a.text}`).join("\n") });
    return { ok: true, lines: [`${f.stem}: asked on ${t.url}; left open for /check-in`] };
  }
  const resolve = await deps.run("gh", [
    "api",
    "graphql",
    "-f",
    `id=${id}`,
    "-f",
    "query=mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}",
  ]);
  if (resolve.code !== 0) return failed("resolve", resolve);
  return { ok: true, lines: [`${f.stem}: replied and resolved ${t.url}`] };
}
