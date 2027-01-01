/**
 * `werkmeister pr adopt` and `werkmeister pr new`: a PR file for work that landed outside the
 * workspace, and one for a follow-up branch after a worktree's PR merged.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import YAML from "yaml";

import { DRAFT_HOLD, draftLine, fetchBase, type PrView, touchesFragment } from "./pr_common.js";
import { type Deps, defaultDeps } from "./pr_deps.js";
import { prRulesPath } from "./pr_guard.js";
import {
  branchTakenBy,
  PAST_MERGE,
  type PrFile,
  parsePrFile,
  prFileDir,
  readPrFiles,
  statusOf,
  writePrFields,
} from "./pr_state.js";
import { refreshPrStatus } from "./pr_status.js";
import { listRepoWorktrees, WorkspaceError } from "./sandbox.js";
import { repoDir } from "./workspace_layout.js";

/**
 * Records work that landed outside the workspace, so the workspace can be
 * closed out: the same as `werkmeister pr adopt`. Give `pr` to adopt an open or
 * merged GitHub PR (it writes a PR file from `gh pr view`, then refreshes its
 * status); give `noPr` with a reason when the fix is already on the base branch
 * and there is no PR. Runs in-process, calls `gh` and `git`, and commits the
 * new PR file to the workspace record.
 *
 * @param ws - The workspace folder's absolute path, e.g. from {@link resolveWorkspaceDir}.
 * @param opts - `pr`: a PR number or URL. `noPr`: why there is no PR.
 *   `repo`: the code worktree it belongs to; needed when the workspace has
 *   more than one.
 * @param deps - The services it uses; leave it at its default.
 * @returns `ok` (always true) and `lines`, the report to print.
 * @throws {@link WorkspaceError} when neither `pr` nor a non-empty `noPr` is
 *   given, the repo is ambiguous, the PR is closed unmerged or already tracked,
 *   its PR file already exists, or `gh pr view` fails.
 *
 * @example
 * ```ts
 * import { adoptPr, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const ws = await resolveWorkspaceDir("my-workspace");
 * const { lines } = await adoptPr(ws, { pr: "https://github.com/acme/api/pull/42" });
 * console.log(lines.join("\n"));
 * ```
 */
export async function adoptPr(
  ws: string,
  opts: { pr?: string; noPr?: string; repo?: string },
  deps: Deps = defaultDeps(),
): Promise<{
  /** Always true: failures throw WorkspaceError. */
  ok: boolean;
  /** The report to print. */
  lines: string[];
}> {
  const dir = prFileDir(ws);
  if (!dir) throw new WorkspaceError("This workspace has no stage to hold a PR file.");
  let repo = opts.repo;
  if (!repo) {
    const wts = await listRepoWorktrees(ws);
    if (wts.length !== 1)
      throw new WorkspaceError(
        `Name the repo — this workspace has ${wts.map((w) => w.repo).join(", ") || "no code worktree"}.`,
      );
    repo = wts[0].repo;
  }
  let file = path.join(dir, `pr-${repo}.md`);
  const taken = () => {
    if (fs.existsSync(file))
      throw new WorkspaceError(`${file} already exists — remove it first to adopt.`);
  };

  let fm: Record<string, unknown>;
  let title: string;
  let unopened: PrFile | null = null;
  if (opts.noPr !== undefined) {
    if (!opts.noPr.trim()) throw new WorkspaceError("--no-pr needs a reason.");
    taken();
    fm = { status: "closed", reason: opts.noPr.trim(), adopted: true };
    title = "No PR: the fix is already on base";
  } else {
    if (!opts.pr) throw new WorkspaceError("Give a PR number or URL, or --no-pr <reason>.");
    const v = await deps.run(
      "gh",
      [
        "pr",
        "view",
        opts.pr,
        "--json",
        "url,headRefName,baseRefName,title,state,isDraft,mergeCommit,files",
      ],
      repoDir(ws, repo),
    );
    if (v.code !== 0) throw new WorkspaceError(`gh pr view ${opts.pr} failed — ${v.stderr.trim()}`);
    const pr = JSON.parse(v.stdout) as PrView & {
      url: string;
      headRefName: string;
      baseRefName: string;
      title: string;
      state: string;
      isDraft?: boolean;
    };
    if (pr.state !== "MERGED" && pr.state !== "OPEN")
      throw new WorkspaceError(
        `${pr.url} is ${pr.state}, not merged — use --no-pr <reason> if the fix landed another way.`,
      );
    const tracked = readPrFiles(ws).find((f) => f.fm["url"] === pr.url);
    if (tracked)
      throw new WorkspaceError(`${pr.url} is already tracked in ${path.basename(tracked.path)}.`);
    const merged = pr.state === "MERGED";
    const existing = fs.existsSync(file) ? parsePrFile(file) : null;
    // SW-735: a PR file never opened (no url) is this PR's record: fill in its fields, keep its body.
    if (existing && !existing.fm["url"]) unopened = existing;
    // The worktree's first PR file is taken: adopt as a follow-up named by PR number (SW-103).
    const followUp = Boolean(existing) && !unopened;
    if (followUp) file = path.join(dir, `pr-${repo}-${/\/pull\/(\d+)/.exec(pr.url)?.[1]}.md`);
    if (!unopened) taken();
    fm = {
      ...(followUp ? { worktree: repo } : {}),
      repo: /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(pr.url)?.[1] ?? "",
      branch: pr.headRefName,
      base: pr.baseRefName,
      status: merged ? "merged" : "open",
      url: pr.url,
      ...(merged ? { merge_sha: pr.mergeCommit?.oid ?? "" } : {}),
      ...(merged && touchesFragment(pr) ? { registry_sync: "pending" } : {}),
      ...(!merged && pr.isDraft
        ? { hold: String(unopened?.fm["hold"] ?? "").trim() || DRAFT_HOLD }
        : {}),
      adopted: true,
    };
    title = pr.title;
  }
  // Through the YAML library: a hand-written `release: @scope/pkg@1.0` is invalid YAML.
  if (unopened) writePrFields(unopened, fm as Record<string, string>);
  else
    fs.writeFileSync(
      file,
      `---\n${YAML.stringify(fm)}---\n# ${title}\n\nAdopted with \`werkmeister pr adopt\`: the work landed outside this workspace.\n`,
    );
  const lines = [`${path.basename(file, ".md").replace(/^pr-/, "")}: adopted as ${fm["status"]}`];
  if (fm["hold"]) lines.push(draftLine(String(fm["url"])));
  if (fm["status"] !== "closed") lines.push(...(await refreshPrStatus(ws, deps)).lines);
  // No-op when refreshPrStatus already committed it.
  lines.push((await deps.commitRecord(ws, "chore: adopt PR", [path.relative(ws, file)])).message);
  return { ok: true, lines };
}

/**
 * Starts a follow-up PR for code written after a worktree's PR merged, the same
 * as `werkmeister pr new <worktree> --slug <slug>`. Creates a fresh branch
 * `<branch>-<slug>` from the base branch (a squash-merged branch's commits are
 * not on base) and writes a draft `pr-<worktree>-<slug>.md` for you to fill in.
 * Runs in-process, calls `git` in the worktree, and commits the new PR file to
 * the workspace record.
 *
 * @param ws - The workspace folder's absolute path, e.g. from {@link resolveWorkspaceDir}.
 * @param worktree - The code worktree's folder name.
 * @param slug - A short name for the follow-up: lowercase letters, digits and dashes.
 * @param deps - The services it uses; leave it at its default.
 * @returns `ok` (always true) and `lines`, the report to print.
 * @throws {@link WorkspaceError} when the slug is invalid, the worktree has no
 *   PR yet or one not yet merged, the file already exists, the worktree has
 *   uncommitted changes, or a `git` step fails.
 *
 * @example
 * ```ts
 * import { newPr, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const ws = await resolveWorkspaceDir("my-workspace");
 * const { lines } = await newPr(ws, "api", "retry-fix");
 * console.log(lines.join("\n"));
 * ```
 */
export async function newPr(
  ws: string,
  worktree: string,
  slug: string,
  deps: Deps = defaultDeps(),
): Promise<{
  /** Always true: failures throw WorkspaceError. */
  ok: boolean;
  /** The report to print. */
  lines: string[];
}> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug))
    throw new WorkspaceError("--slug: lowercase letters, digits and dashes.");
  const dir = prFileDir(ws);
  if (!dir) throw new WorkspaceError("This workspace has no stage to hold a PR file.");
  const mine = readPrFiles(ws).filter((f) => f.dir === worktree);
  if (!mine.length)
    throw new WorkspaceError(
      `No PR file for ${worktree} yet — the first PR is pr-${worktree}.md (format: ${prRulesPath(ws)}).`,
    );
  const live = mine.filter((f) => !PAST_MERGE.has(statusOf(f)));
  if (live.length)
    throw new WorkspaceError(
      `${worktree} still has ${live.map((f) => `${f.stem} (${statusOf(f)})`).join(", ")} — the worktree holds one branch at a time; finish or close that PR first.${
        live.some((f) => statusOf(f) !== "draft")
          ? " If it has merged, run werkmeister pr status first to record it."
          : ""
      }`,
    );
  const file = path.join(dir, `pr-${worktree}-${slug}.md`);
  if (fs.existsSync(file)) throw new WorkspaceError(`${file} already exists.`);
  const wt = repoDir(ws, worktree);
  const prev = mine.find((f) => f.stem === worktree) ?? mine[0];
  const first = String(prev.fm["branch"] ?? "");
  const branch = `${first}-${slug}`;
  const taken = branchTakenBy(branch, first);
  if (taken)
    throw new WorkspaceError(
      `${branch} belongs to the workspace ${taken}, so pr push would refuse it: choose another --slug.`,
    );
  const dirty = await deps.run("git", ["-C", wt, "status", "--porcelain"]);
  if (dirty.code !== 0 || dirty.stdout.trim())
    throw new WorkspaceError(
      `${worktree} has uncommitted changes — commit or stash them first.${dirty.stderr.trim() ? ` ${dirty.stderr.trim()}` : ""}`,
    );
  const base = String(prev.fm["base"] ?? "main");
  const fetched = await fetchBase(wt, base, deps);
  if (fetched.code !== 0) throw new WorkspaceError(`git fetch failed — ${fetched.stderr.trim()}`);
  const args = ["switch", "--no-track", "-c", branch, `origin/${base}`];
  const switched = await deps.run("git", ["-C", wt, ...args]);
  if (switched.code !== 0)
    throw new WorkspaceError(`git switch failed — ${switched.stderr.trim()}`);
  const fm = { worktree, repo: prev.fm["repo"], branch, base, status: "draft" };
  fs.writeFileSync(
    file,
    `---\n${YAML.stringify(fm)}---\n# <PR title>\n\n<body: summary, test and exercise results, acceptance table: a result cell of exactly PASS, FAIL or MANUAL (only the reviewer can check it), evidence in its own column — see ${path.basename(prRulesPath(ws))}>\n`,
  );
  const rel = path.relative(ws, file);
  return {
    ok: true,
    lines: [
      `${worktree}-${slug}: draft ${rel} on ${branch} (from origin/${base})`,
      (await deps.commitRecord(ws, "chore: start follow-up PR", [rel])).message,
    ],
  };
}
