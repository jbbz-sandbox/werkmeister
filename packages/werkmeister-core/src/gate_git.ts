/**
 * The gate's git and GitHub checks on a worktree: push access, the base, the PR's repo and merge
 * rules, grouped commits, and the tree and snapshot of uncommitted work.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { GateCheck } from "./gate_files.js";
import { standardsDirPath } from "./global_config.js";
import { groupOf, issueIdOf } from "./issue_tracker.js";
import { originSlug } from "./machine_setup.js";
import {
  countFolds,
  FOLD_ADVICE,
  fetchBase,
  fixtureSkipsPush,
  GITHUB_HINT,
  sha,
} from "./pr_common.js";
import type { Deps } from "./pr_deps.js";
import { type PrFile, type Run, readPrFiles } from "./pr_state.js";
import { warn } from "./reporter.js";
import { repoDir, repoRel } from "./workspace_layout.js";

/** SW-1444: *dir* is a worktree of the repo that holds the standards tree, and *files* are all in that tree. */
export async function inStandardsTree(dir: string, files: string[], deps: Deps): Promise<boolean> {
  const locate = async (at: string) => {
    const args = ["rev-parse", "--path-format=absolute", "--git-common-dir", "--show-prefix"];
    const r = await deps.run("git", ["-C", at, ...args]);
    const [common = "", prefix = ""] = r.code ? [] : r.stdout.split("\n");
    return { common, prefix };
  };
  const [here, tree] = [await locate(dir), await locate(standardsDirPath())];
  return (
    here.common !== "" &&
    here.common === tree.common &&
    files.every((f) => f.startsWith(tree.prefix))
  );
}

/** Origin's push URL when it is GitHub over HTTPS, else null. */
async function githubHttpsOrigin(dir: string, deps: Deps): Promise<URL | null> {
  const r = await deps.run("git", ["-C", dir, "remote", "get-url", "--push", "origin"]);
  const url = r.stdout.trim();
  const at = URL.canParse(url) ? new URL(url) : null;
  return at?.protocol === "https:" && at.hostname === "github.com" ? at : null;
}

/** The OAuth scopes of the login git pushes to GitHub with, or null when they can't be read. */
async function pushScopes(dir: string, origin: URL, deps: Deps): Promise<string[] | null> {
  // gh's scopes say nothing about a login in the URL or from another credential helper.
  if (origin.username || origin.password) return null;
  const args = ["config", "--get-urlmatch", "credential.helper", "https://github.com"];
  const helper = await deps.run("git", ["-C", dir, ...args]);
  if (helper.code || !/\bgh\b.* auth git-credential/.test(helper.stdout)) return null;
  const ask = ["api", "-i", "--hostname", "github.com", "user"];
  const user = await deps.run("gh", ask, undefined, undefined, 60_000);
  // A fine-grained or app token has no such header; an empty one is a login with no scopes.
  const scopes = user.code ? undefined : /^x-oauth-scopes:(.*)$/im.exec(user.stdout)?.[1];
  return scopes?.split(",").map((s) => s.trim()) ?? null;
}

/**
 * SW-1735: GitHub refuses a push that changes a workflow file from a login without the `workflow` scope, which a dry
 * run never shows, since it sends no commits. Answers *can*, the row's text when git itself may push, unless that rule
 * reaches *files* and the scope isn't known to be there.
 */
async function workflowScope(can: string, dir: string, files: string[], deps: Deps) {
  // No exception for a file origin's branch already holds: the tracking ref that would say so can be stale.
  const file = files.find((f) => f.startsWith(".github/workflows/"));
  const origin = file ? await githubHttpsOrigin(dir, deps) : null;
  if (!origin) return { ok: true, detail: can };
  const scopes = await pushScopes(dir, origin, deps);
  if (scopes?.includes("workflow")) return { ok: true, detail: can };
  return scopes
    ? {
        ok: false,
        detail: `${file} changed, and the gh login lacks the \`workflow\` scope GitHub asks for to push that. Run \`gh auth refresh -h github.com -s workflow\`, then rerun`,
      }
    : {
        ok: true,
        detail: `${can}; ${file} changed, and the gate could not read whether the login has GitHub's \`workflow\` scope, which that push needs`,
      };
}

/** Can *branch*, which changes *files*, be pushed? Missing access fails only after the whole gate otherwise (SW-408); a dry run writes nothing. */
export async function pushCheck(dir: string, branch: string, files: string[], deps: Deps) {
  if (await fixtureSkipsPush(dir, deps))
    return { ok: true, skipped: true, detail: "skipped (fixture, origin is not local)" };
  // --no-verify: a dry run still fires the pre-push hook, a test run on the host in a quick row.
  // `--`: the PR file names the branch, and `--no-dry-run` there would push for real.
  const args = ["push", "--dry-run", "--no-verify", "origin", "--", branch];
  const push = await deps.run("git", ["-C", dir, ...args]);
  if (push.code) {
    const detail = `${(push.stderr || push.stdout).trim()} — load a key (\`ssh-add\`) or fix origin's credentials, then rerun; ${GITHUB_HINT}`;
    return { ok: false, skipped: false, detail };
  }
  const can = `can push ${branch} to origin`;
  return { skipped: false, ...(await workflowScope(can, dir, files, deps)) };
}

/** SW-1310: pushCheck for `pr gate --tests`, where the PR file, and so its `branch:`, may not exist yet. */
export async function testsPushRow(
  dir: string,
  file: PrFile,
  files: string[],
  deps: Deps,
): Promise<GateCheck> {
  const checkedOut = async () =>
    (await deps.run("git", ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
  const branch = String(file.fm["branch"] ?? "") || (await checkedOut()) || "HEAD";
  const { ok, detail } = await pushCheck(dir, branch, files, deps);
  // git compares the refs only once origin let it in: a fix folded into a pushed branch is no access failure.
  if (!ok && detail.includes("[rejected]")) {
    const can = `can push ${branch} to origin (rewritten since the last push: \`werkmeister pr push\`)`;
    return { name: "push", ...(await workflowScope(can, dir, files, deps)) };
  }
  return { name: "push", ok, detail };
}

/**
 * SW-1660: `pr open` rebases an unpushed branch that is behind its base and tests the result again, so a
 * `pr gate --tests` pass on the old base is wasted. Says so before the rows; never fails the gate.
 */
export async function warnBehindBase(
  ws: string,
  file: PrFile,
  dir: string,
  base: string,
  deps: Deps,
) {
  const git = (args: string[]) => deps.run("git", ["-C", dir, ...args]);
  const branch =
    String(file.fm["branch"] ?? "") ||
    (await git(["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
  // A pushed branch is not rebased by `pr open`.
  const remote = `refs/remotes/origin/${branch}`;
  if ((await git(["rev-parse", "--verify", "-q", remote])).code === 0) return;
  // A worktree with no commit or edit of its own has no PR to open: `--tests` gates every worktree.
  const ahead = await git(["rev-list", "--count", `origin/${base}..HEAD`]);
  if (ahead.code === 0 && ahead.stdout.trim() === "0") {
    const status = await git(["status", "--porcelain"]);
    if (status.code === 0 && !status.stdout.trim()) return;
  }
  // When the fetch fails or takes over a minute, count against the origin/<base> already here.
  if (!(await fixtureSkipsPush(dir, deps))) await fetchBase(dir, base, deps, 60_000);
  const behind = await git(["rev-list", "--count", `HEAD..origin/${base}`]);
  const count = behind.code ? 0 : Number(behind.stdout.trim());
  if (count > 0)
    warn(
      `${file.dir}: ${count} commit${count === 1 ? "" : "s"} behind origin/${base}, and not pushed yet: \`werkmeister pr open\` will rebase it, when that applies cleanly, and run these tests again. ` +
        `To run them once, stop this run, commit any changes, \`git -C ${repoRel(ws, file.dir)} rebase --no-update-refs origin/${base}\`, and rerun`,
    );
}

/** The PR file's `repo:` must be the code worktree's origin; `gh pr create` fails obscurely otherwise (SW-194). */
export async function repoCheck(
  ws: string,
  dir: string,
  file: PrFile,
  deps: Deps,
): Promise<[boolean, string]> {
  const got = String(file.fm["repo"] ?? "");
  const r = await deps.run("git", ["-C", dir, "remote", "get-url", "origin"]);
  const want = r.code === 0 ? originSlug(r.stdout) : null;
  if (!want)
    return [
      false,
      `cannot read ${file.dir}'s origin: ${r.stderr.trim() || r.stdout.trim() || "no URL"}`,
    ];
  return want.toLowerCase() === got.toLowerCase()
    ? [true, `repo: ${got}`]
    : [
        false,
        `PR file repo: is ${got || "missing"}, but ${file.dir}'s origin is ${want} — set repo: to ${want} (git -C ${repoRel(ws, file.dir)} remote get-url origin)`,
      ];
}

/**
 * SW-457: a grouped PR needs rebase and merge to keep one commit per ticket. A warning, never a
 * failure: on a squash-only base the way out (bypass, or change the ruleset) is the person's call.
 * shortcut: reads rulesets only, not the repo's own allow_rebase_merge; add it when a ruleset-less repo bites.
 */
export async function mergeCheck(dir: string, file: PrFile, deps: Deps): Promise<string> {
  const base = String(file.fm["base"] ?? "main");
  const r = await deps.run(
    "gh",
    ["api", `repos/${String(file.fm["repo"] ?? "")}/rules/branches/${base}`],
    dir,
  );
  let rules: { type?: string; parameters?: Record<string, unknown> }[];
  try {
    if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim() || `exit ${r.code}`);
    rules = JSON.parse(r.stdout);
    if (!Array.isArray(rules)) throw new Error("not a list of rules");
  } catch (e) {
    return `warning: could not read ${base}'s rules — ${e instanceof Error ? e.message : String(e)}`;
  }
  // SW-462: a merge queue's method applies to every PR, whatever the PR rule allows.
  const queue = rules.find((x) => x.type === "merge_queue")?.parameters?.["merge_method"];
  if (queue !== undefined)
    return String(queue).toUpperCase() === "REBASE"
      ? `rebase allowed on ${base} (merge queue)`
      : `warning: ${base}'s merge queue merges with ${String(queue)}; a grouped PR needs rebase — say so at the top of the body and bypass the queue to rebase-merge it`;
  // One entry per active ruleset (org and repo); a method is allowed only when every rule allows it.
  for (const x of rules.filter((x) => x.type === "pull_request")) {
    const allowed = x.parameters?.["allowed_merge_methods"];
    if (Array.isArray(allowed) && !allowed.includes("rebase"))
      return `warning: ${base}'s ruleset allows ${allowed.join(", ") || "no method"} only; a grouped PR needs rebase and merge to keep one commit per ticket — allow rebase, or merge it another way`;
  }
  return `rebase allowed on ${base}`;
}

/**
 * SW-829: `pr open` and the ship move every `group:` member with the lead, so a member no commit
 * subject on the branch names would ship as Done. A warning like SW-457's: dropping it is the
 * person's call. Reads every PR file's worktree, since a member's commit may sit in another repo.
 */
export async function groupCheck(
  ws: string,
  cfg: Record<string, unknown>,
  file: PrFile,
  deps: Deps,
): Promise<string> {
  const lead = issueIdOf(cfg);
  const members = groupOf(cfg).filter((m) => m !== lead);
  const ranges = new Map<string, string>();
  for (const f of readPrFiles(ws))
    ranges.set(f.dir, `origin/${String(f.fm["base"] ?? "main")}..HEAD`);
  const subjects: string[] = [];
  const empty: string[] = [];
  for (const [d, range] of ranges) {
    const r = await deps.run("git", ["-C", repoDir(ws, d), "log", "--format=%s", range]);
    if (r.code !== 0)
      return `warning: could not read ${d}'s commits in ${range} — ${(r.stderr || r.stdout).trim() || `exit ${r.code}`}`;
    subjects.push(...r.stdout.split("\n"));
    // SW-1297: a commit with no stat line changes nothing, and Rebase and merge drops it.
    const stat = await deps.run("git", [
      "-C",
      repoDir(ws, d),
      "log",
      "--no-merges",
      "--format=%x00%s",
      "--shortstat",
      range,
    ]);
    if (stat.code === 0)
      // The shortstat follows the subject line, so a subject saying "changed" can't hide an empty commit.
      for (const c of stat.stdout.split("\0").slice(1))
        if (!/\bchanged\b/.test(c.slice(c.indexOf("\n"))))
          empty.push(`"${c.split("\n")[0]}" (${d})`);
  }
  // SW-1297: a member verified with no code change ships no commit; the PR body lists it instead.
  const verified = verifiedNoChange(file.body);
  // A whole key, any case: SW-3 is not named by SW-30 or XSW-3; sw-3 is.
  const named = (key: string) => {
    const re = new RegExp(
      `(^|[^A-Za-z0-9-])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![0-9])`,
      "i",
    );
    return subjects.some((s) => re.test(s));
  };
  const missing = members.filter((m) => !named(m) && !verified.has(m.toUpperCase()));
  const emptyWarning = empty.length
    ? `warning: empty commit ${empty.join(", ")}: Rebase and merge drops it — drop the commit and list its ticket under "verified, no change:" in the PR body`
    : "";
  if (!missing.length) {
    const listed = members.filter((m) => !named(m));
    const ok = `every group: member has a commit${listed.length ? ` or is listed as verified, no change (${listed.join(", ")})` : ""}: ${members.join(", ")}`;
    return emptyWarning ? `${emptyWarning}\n${ok}` : ok;
  }
  const where = [...ranges].map(([d, range]) => `${range} (${d})`).join(", ");
  const branch = String(file.fm["branch"] ?? "");
  const comment = `Dropped from ${lead ? `${lead}'s` : "the"} grouped PR${branch ? ` (branch ${branch})` : ""}: no commit for it`;
  // shortcut: "To Do" is Jira's default; a GitHub tracker or a renamed status needs its own name, add a todo point if that bites.
  return [
    ...(emptyWarning ? [emptyWarning] : []),
    ...missing.map(
      (m) =>
        `warning: ${m} has no commit in ${where}, so it would ship as Done with this PR — list it under "verified, no change:" in the PR body if it needed none, else remove it from group: in .werkmeister/workspace.yml, then put it back: werkmeister issue update ${m} --status "To Do" --comment ${JSON.stringify(comment)}`,
    ),
  ].join("\n");
}

/**
 * The issue keys a PR body lists as verified with no code change: those on a line holding
 * `verified, no change` (any case) and on the list lines right after it, up to a blank line.
 */
export function verifiedNoChange(body: string): Set<string> {
  const keys = new Set<string>();
  let inList = false;
  for (const line of body.split("\n")) {
    // A line that starts `verified, no change:` opens a list; one naming it mid-line counts only its own keys.
    if (/^[\s>*_-]*verified, no change:/i.test(line)) inList = true;
    else if (!line.trim()) inList = false;
    const here = /verified, no change/i.test(line);
    if (inList || here)
      for (const k of line.match(/\b[A-Za-z][A-Za-z0-9]*-\d+\b/g) ?? []) keys.add(k.toUpperCase());
  }
  return keys;
}

const WIP_KEEP = 5;

/** Runs git in *dir* and returns its trimmed output; throws git's first error line. */
const gitOrThrow =
  (dir: string, deps: Pick<Deps, "run">, env?: Record<string, string>) =>
  async (...args: string[]) => {
    const r = await deps.run("git", ["-C", dir, ...args], undefined, env);
    if (r.code !== 0)
      throw new Error(r.stderr.trim().split("\n")[0] || `git ${args[0]} exit ${r.code}`);
    return r.stdout.trim();
  };

/**
 * The git tree of *dir*'s files as they are on disk, untracked ones included: what `HEAD^{tree}` is once they
 * are all committed. Through a temporary index, so the worktree and its index stay untouched.
 */
async function diskTree(dir: string, deps: Pick<Deps, "run">): Promise<string> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wm-wip-"));
  try {
    const git = gitOrThrow(dir, deps, { GIT_INDEX_FILE: path.join(tmp, "index") });
    await git("read-tree", "HEAD");
    await git("add", "-A");
    return sha(await git("write-tree"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** diskTree, or "" when git fails: the gate then neither records nor reuses a pass (SW-1610). */
export const treeOrNone = (dir: string, deps: Pick<Deps, "run">) =>
  diskTree(dir, deps).catch(() => "");

/**
 * SW-1350: saves *dir*'s uncommitted tree, untracked files included, to `refs/werkmeister/wip/<workspace>/<time>`
 * in its source repo, leaving the worktree and its index untouched. sw-403 lost most of
 * a worktree mid-gate with its work only on disk. Never fails the gate: the row is always ok.
 */
export async function snapshotWip(
  dir: string,
  workspace: string,
  deps: Pick<Deps, "run">,
  keep = WIP_KEEP,
): Promise<GateCheck> {
  const row = (detail: string): GateCheck => ({ name: "snapshot", ok: true, detail });
  // A fixed identity: commit-tree fails on a machine or container with no user.name.
  const git = gitOrThrow(dir, deps, {
    GIT_AUTHOR_NAME: "werkmeister",
    GIT_AUTHOR_EMAIL: "werkmeister@localhost",
    GIT_COMMITTER_NAME: "werkmeister",
    GIT_COMMITTER_EMAIL: "werkmeister@localhost",
  });
  try {
    const tree = await diskTree(dir, deps);
    if (tree === (await git("rev-parse", "HEAD^{tree}"))) return row("nothing uncommitted");
    const prefix = `refs/werkmeister/wip/${workspace}/`;
    const list = async () =>
      (await git("for-each-ref", "--sort=-refname", "--format=%(refname) %(tree)", prefix))
        .split("\n")
        .filter(Boolean)
        .map((l) => l.split(" "));
    // A rerun on the same tree, a damaged one above all, must not push the last good snapshot out.
    const [newest, newestTree] = (await list())[0] ?? [];
    if (newestTree === tree) return row(`unchanged since ${newest}`);
    const commit = sha(
      await git("commit-tree", tree, "-p", "HEAD", "-m", `werkmeister wip ${workspace}`),
    );
    const ref = prefix + new Date().toISOString().replace(/[-:.]/g, "");
    await git("update-ref", ref, commit);
    for (const [old] of (await list()).slice(keep)) await git("update-ref", "-d", old as string);
    // The ref is a whole tree on the pre-gate HEAD: checkout fits only there, cherry-pick after `pr open` rebased.
    return row(
      `saved uncommitted changes to ${ref} (restore: git checkout ${ref} -- . on its parent commit, or git cherry-pick --no-commit ${ref} after a rebase)`,
    );
  } catch (e) {
    return row(
      `could not save uncommitted changes — ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/**
 * SW-1355: true when every diff3 conflict block in *file* has its HEAD side equal to its base side (the
 * reverted commit's own lines) once whitespace is removed: a later commit only reformatted them.
 * shortcut: whitespace only; a formatter's added comma or parenthesis reads as a content conflict.
 */
function formattingOnly(file: string): boolean {
  let text: string;
  try {
    // A conflicted symlink is not followed out of the throwaway clone.
    if (!fs.lstatSync(file).isFile()) return false;
    text = fs.readFileSync(file, "utf8");
  } catch {
    return false;
  }
  const blocks = [
    ...text.matchAll(/^<{7}[^\n]*\n([\s\S]*?)^\|{7}[^\n]*\n([\s\S]*?)^={7}\n[\s\S]*?^>{7}/gm),
  ];
  const bare = (s: string) => s.replace(/\s+/g, "");
  return blocks.length > 0 && blocks.every(([, ours, base]) => bare(ours) === bare(base));
}

/**
 * SW-1139: each commit of a grouped PR must revert alone. sw-1116 found two that conflicted only at
 * review (one shared test file, adjacent lines), and fixing it meant rebuilding every commit. Each
 * commit is reverted in its own throwaway clone of HEAD, so HEAD and the working tree are untouched.
 * SW-1337: a clone, not `git worktree add`, which registered each copy in the shared `.git/worktrees`
 * of the host checkout every workspace uses, and left it there when the run was killed.
 */
export async function revertAloneCheck(
  dir: string,
  base: string,
  deps: Pick<Deps, "run">,
): Promise<[boolean, string]> {
  const range = `origin/${base}..HEAD`;
  const list = await deps.run("git", ["-C", dir, "rev-list", "--reverse", "--no-merges", range]);
  if (list.code !== 0)
    return [false, `cannot list commits in ${range} — ${(list.stderr || list.stdout).trim()}`];
  const shas = list.stdout.split("\n").filter(Boolean);
  if (shas.length < 2) return [true, `fewer than 2 commits in ${range}, nothing to check`];
  const head = (await deps.run("git", ["-C", dir, "rev-parse", "HEAD"])).stdout.trim();
  const failed: string[] = [];
  for (const sha of shas) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "werkmeister-revert-"));
    const wt = path.join(tmp, "wt");
    try {
      // --shared reads the source's objects in place and writes nothing into its .git.
      // No repo hook (post-checkout) runs on the host mid-gate, as with the auto-rebase.
      const clone = await deps.run("git", ["clone", "-q", "--shared", "--no-checkout", dir, wt]);
      const add =
        clone.code !== 0
          ? clone
          : await deps.run("git", [
              "-c",
              "core.hooksPath=/dev/null",
              "-C",
              wt,
              "checkout",
              "-q",
              "--detach",
              head,
            ]);
      if (add.code !== 0)
        return [false, `cannot make a throwaway clone — ${(add.stderr || add.stdout).trim()}`];
      // diff3 markers carry the commit's own side, so a formatting-only conflict can be told apart (SW-1355).
      const revert = ["-c", "merge.conflictStyle=diff3", "-C", wt, "revert", "--no-commit", sha];
      if ((await deps.run("git", revert)).code === 0) continue;
      const files = await deps.run("git", ["-C", wt, "diff", "--name-only", "--diff-filter=U"]);
      const subject = await deps.run("git", ["-C", dir, "log", "-1", "--format=%s", sha]);
      const conflicted = files.stdout.trim().split("\n").filter(Boolean);
      const drift =
        conflicted.length > 0 && conflicted.every((f) => formattingOnly(path.join(wt, f)));
      failed.push(
        `${sha.slice(0, 7)} ${subject.stdout.trim()} does not revert alone (conflicts in ${conflicted.join(", ") || "unknown files"})${drift ? `: formatting only — a later commit reformatted its lines. Fold two fixups: one on that commit putting the old form back, one on ${sha.slice(0, 7)} applying the new form, then werkmeister pr autosquash` : ""}`,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  if (!failed.length)
    return [true, `each of ${shas.length} commits reverts with no conflict (not built)`];
  const folds = await countFolds(dir, range.split("..")[0], deps);
  return [
    false,
    `${folds ? `${FOLD_ADVICE(folds)}\n` : ""}${failed.join("\n")}\nput each ticket's tests in a file of its own and keep tickets off adjacent lines, then rebuild the commits`,
  ];
}

export const LOCKFILES =
  /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|Gemfile\.lock|poetry\.lock|uv\.lock|Cargo\.lock|go\.sum|composer\.lock)$/;

/**
 * SW-1181: the gate's own rows reinstall after its rebase (the setup one-shot re-checks the lockfile,
 * SW-362, SW-541), but a row run by hand afterwards would use the old dependencies.
 */
export function relocked(theirs: Set<string>, base: string): string {
  const locks = [...theirs].filter((f) => LOCKFILES.test(f));
  return locks.length
    ? `; origin/${base} changed ${locks.join(", ")}: reinstall in the container before running a test row by hand (\`werkmeister feature up\` reruns the install)`
    : "";
}

/** Files changed since the merge-base *mb*, committed or not, plus untracked ones, as one `git diff --name-only`-shaped result. */
export async function uncommittedDiff(
  dir: string,
  mb: Awaited<ReturnType<Run>>,
  deps: Deps,
): Promise<Awaited<ReturnType<Run>>> {
  if (mb.code !== 0) return mb;
  const changed = await deps.run("git", ["-C", dir, "diff", "--name-only", mb.stdout.trim()]);
  if (changed.code !== 0) return changed;
  const untracked = await deps.run("git", [
    "-C",
    dir,
    "ls-files",
    "--others",
    "--exclude-standard",
  ]);
  if (untracked.code !== 0) return untracked;
  const files = new Set([changed.stdout, untracked.stdout].join("\n").split("\n").filter(Boolean));
  return { ...changed, stdout: [...files].join("\n") };
}
