/**
 * `werkmeister pr hold` (SW-1696): while a session fixes a review comment, its open PR says it is not ready to merge.
 * A draft can't be queued or merged. The PR file's `fixing:` marks a draft made here, so one the person made stays.
 * shortcut: an agent can write `fixing:` by hand and mark its own PR ready; ask GitHub who drafted it if that matters.
 */

import { setTimeout as delay } from "node:timers/promises";
import { WorkspaceError } from "./errors.js";
import {
  execRun,
  isOwnBranch,
  notOwnWorktree,
  ownBranch,
  ownWorktree,
  type PrFile,
  type Run,
  readPrFiles,
  reason,
  statusOf,
  strayFile,
  writePrFields,
} from "./pr_state.js";
import { originSlug } from "./repo_origin.js";

/** A session's own PR comments post as the person's GitHub account; this footer is how `pr watch` tells them apart. */
export const OWN_FOOTER = "Generated with [Claude Code]";

/** How a hold ends, a new commit first: it is the usual fix, and `pr push` refuses one (SW-1745). */
export const readyAgain = (repo = "") => {
  const cmd = (sub: string, flag = "") =>
    ["werkmeister pr", sub, repo, flag].filter(Boolean).join(" ");
  return `  To mark it ready again: for a new commit, git push, then ${cmd("hold", "--done")}; for a rewrite (an amend, a fold, a rebase), ${cmd("push")}; with nothing to push, only the --done`;
};

/** What `pr hold` reads of a PR on GitHub. */
interface LivePr {
  id: string;
  state: string;
  isDraft: boolean;
  isCrossRepository: boolean;
  headRefName: string;
  isInMergeQueue: boolean;
  headRefOid: string;
}

const FIELDS = "id state isDraft isCrossRepository headRefName isInMergeQueue headRefOid";

// GitHub shows a push on the PR a moment later. Marked ready before that, the review of the fix is skipped (SW-1736).
const HEAD_POLL_MS = 2_000;
const HEAD_WAIT_MS = 60_000;

/** Write *f*'s `fixing:`, checked again right before: a gh call can sit between the last read and this. */
function setFixing(ws: string, f: PrFile, fixing: string | undefined): void {
  const stray = strayFile(ws, f);
  if (stray) throw new WorkspaceError(stray);
  writePrFields(f, { fixing });
}

/**
 * *f*'s PR as GitHub has it, or why it can't be touched. An agent can write the PR file, so only a PR on the
 * worktree's own origin (as `pr thread` checks) and from a branch `pr push` would push counts.
 */
async function readPr(ws: string, f: PrFile, run: Run): Promise<LivePr | string> {
  const url = String(f.fm["url"]);
  const at = ownWorktree(ws, f.dir, run);
  if ("why" in at)
    return at.unset ? at.why : `${f.dir} is not one of this workspace's worktrees (${at.why})`;
  const origin = await at.run("git", ["-C", at.dir, "remote", "get-url", "origin"]);
  const slug = origin.code === 0 ? originSlug(origin.stdout) : null;
  // The whole URL: gh and GitHub each parse what they are given.
  const repo = /^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)\/pull\/\d+$/.exec(url)?.[1];
  if (!slug || slug.toLowerCase() !== repo?.toLowerCase())
    return `${url} is not a PR on ${f.dir}'s origin (${slug ?? "origin unreadable"})`;
  const query = `query($url:URI!){resource(url:$url){... on PullRequest{${FIELDS}}}}`;
  const r = await run("gh", ["api", "graphql", "-f", `url=${url}`, "-f", `query=${query}`]);
  let pr: LivePr | undefined;
  try {
    pr = JSON.parse(r.stdout).data.resource;
  } catch {}
  if (!pr?.id) return `cannot read ${url}: ${r.stderr.trim() || "GitHub has no such PR"}`;
  // After the calls above, so a file swapped during them is seen.
  const stray = strayFile(ws, f);
  if (stray) return stray;
  const own = ownBranch(ws);
  const head = pr.headRefName;
  const ours = isOwnBranch(head, own, readPrFiles(ws));
  if (pr.isCrossRepository || !ours || head !== String(f.fm["branch"] ?? ""))
    return `${url} is on ${pr.isCrossRepository ? "a fork's " : ""}${head}, not this workspace's own ${own} branch`;
  return pr;
}

/** The commit *f*'s branch is at on origin ("" when it isn't there), or why that can't be read. */
async function originTip(
  ws: string,
  f: PrFile,
  run: Run,
): Promise<{ sha: string } | { why: string }> {
  const at = ownWorktree(ws, f.dir, run);
  if ("why" in at) return at;
  const branch = String(f.fm["branch"] ?? "");
  const r = await at.run("git", ["-C", at.dir, "ls-remote", "origin", `refs/heads/${branch}`]);
  return r.code
    ? { why: `cannot read ${branch} on origin: ${r.stderr.trim()}` }
    : { sha: r.stdout.split(/\s/)[0] ?? "" };
}

/**
 * Lift *f*'s hold: mark the PR ready, unless `hold:` keeps it a draft for another reason. `pr push` calls it after a
 * push, with the *sha* it pushed; `pr hold --done` has none, so origin's is read. *line* says what the PR is now.
 */
export async function releaseHold(
  ws: string,
  f: PrFile,
  run: Run,
  { sha, sleep }: { sha?: string; sleep: (ms: number) => Promise<void> },
): Promise<{ ok: boolean; line: string }> {
  const url = String(f.fm["url"]);
  const other = reason(f.fm["hold"]);
  let pushed = sha;
  let pr = await readPr(ws, f, run);
  for (let waited = 0; ; waited += HEAD_POLL_MS) {
    if (typeof pr === "string") return { ok: false, line: `still on hold: ${pr}` };
    const marksReady = pr.state === "OPEN" && pr.isDraft && !other;
    if (!marksReady) break;
    if (pushed === undefined) {
      const tip = await originTip(ws, f, run);
      if ("why" in tip) return { ok: false, line: `still on hold: ${tip.why}` };
      pushed = tip.sha;
    }
    if (!pushed || pr.headRefOid === pushed) break;
    if (waited >= HEAD_WAIT_MS)
      return {
        ok: false,
        line: `still on hold: after ${HEAD_WAIT_MS / 1000} s GitHub shows ${pr.headRefOid} on ${url}, not the pushed ${pushed}. In a moment, run werkmeister pr hold ${f.stem} --done`,
      };
    await sleep(HEAD_POLL_MS);
    pr = await readPr(ws, f, run);
  }
  if (pr.state === "OPEN" && pr.isDraft && !other) {
    const ready = await run("gh", ["pr", "ready", url]);
    if (ready.code)
      return {
        ok: false,
        line: `still a draft: ${ready.stderr.trim()}; run werkmeister pr hold ${f.stem} --done`,
      };
  }
  const why = reason(f.fm["fixing"]);
  setFixing(ws, f, undefined);
  if (pr.state !== "OPEN") return { ok: true, line: `hold dropped: ${url} is ${pr.state}` };
  return {
    ok: true,
    line: other
      ? `hold lifted, but the PR stays a draft: ${other}`
      : `ready to merge again; if it was in the merge queue, the person queues it again. If the fix is not pushed yet (${why}), run werkmeister pr hold again`,
  };
}

/** Take *pr* out of the merge queue: gh's error if it failed, and *line*, what to tell the person. */
async function dequeue(pr: LivePr, run: Run): Promise<{ error: string; line: string }> {
  const query = "query=mutation($id:ID!){dequeuePullRequest(input:{id:$id}){clientMutationId}}";
  const r = await run("gh", ["api", "graphql", "-f", `id=${pr.id}`, "-f", query]);
  if (!r.code) return { error: "", line: "taken out of the merge queue: tell the person" };
  const error = r.stderr.trim();
  return {
    error,
    line: `it may still be in the merge queue: ask the person to take it out. ${error}`,
  };
}

/** Make *f*'s PR a draft: null, or why it isn't one, with `fixing:` cleared unless that can't be read. */
async function makeDraft(ws: string, f: PrFile, run: Run): Promise<string | null> {
  const draft = await run("gh", ["pr", "ready", "--undo", String(f.fm["url"])]);
  if (!draft.code) return null;
  // A gh that timed out can still have made the draft, and only `fixing:` lets anything lift it.
  const after = await readPr(ws, f, run);
  if (typeof after === "string")
    return `${draft.stderr.trim()}; its state is unread, so the hold stays recorded`;
  if (after.isDraft) return null;
  setFixing(ws, f, undefined);
  return draft.stderr.trim();
}

/**
 * Put the open PR in *only*'s worktree on hold for a reason, or lift that hold (`done`). Holding makes it a draft,
 * takes it out of the merge queue and comments the reason, then reads the PR back: a queued draft can still merge.
 */
export async function holdPr(
  ws: string,
  only: string | undefined,
  ask: { reason: string } | { done: true },
  deps: { run: Run; sleep?: (ms: number) => Promise<void> } = { run: execRun },
): Promise<{ ok: boolean; lines: string[] }> {
  const { run, sleep = (ms) => delay(ms) } = deps;
  const refuse = (why: string) => ({ ok: false, lines: [`refused: ${why}`] });
  const all = readPrFiles(ws);
  const files = all.filter(
    (f) => (!only || f.stem === only || f.dir === only) && statusOf(f) === "open" && f.fm["url"],
  );
  const [f] = files;
  if (!f)
    return refuse(
      `no open PR${only ? ` for ${only}` : ""} (a PR file with status: open and a url)`,
    );
  if (files.length > 1)
    return refuse(`${files.length} open PRs; name one: ${files.map((x) => x.stem).join(", ")}`);
  if ("done" in ask) {
    if (!reason(f.fm["fixing"])) return refuse(`${f.stem} is not on hold`);
    const { ok, line } = await releaseHold(ws, f, run, { sleep });
    return { ok, lines: [`${f.stem}: ${line}`] };
  }
  // One line, and no `---`: updateNoteStatus ends the frontmatter at the first `---` anywhere.
  const why = ask.reason.trim().replace(/\s+/g, " ").replace(/-{3,}/g, "—");
  // `pr hold app` with the reason forgotten would comment "app" on the PR.
  if (!why || all.some((x) => x.stem === why) || !notOwnWorktree(ws, why))
    return refuse('the hold needs its reason: werkmeister pr hold [repo] "<what you are fixing>"');
  const url = String(f.fm["url"]);
  const merged = (pr: LivePr) =>
    `${url} is ${pr.state}: the fix needs its own PR, werkmeister pr new ${f.dir} --slug <slug>`;
  const failed = (what: string) => ({ ok: false, lines: [`${f.stem}: NOT on hold: ${what}`] });

  const before = await readPr(ws, f, run);
  if (typeof before === "string") return refuse(before);
  if (before.state !== "OPEN") return refuse(merged(before));
  // A draft the person made, or `hold:` did, is not ours to mark ready later. Written first, so a run that dies
  // between the two can be undone.
  const mine = !before.isDraft || !!reason(f.fm["fixing"]);
  if (mine) setFixing(ws, f, why);
  // Before the draft: a PR that can't become one must not merge from the queue either.
  const queue = before.isInMergeQueue ? await dequeue(before, run) : null;
  const undrafted = before.isDraft ? null : await makeDraft(ws, f, run);
  if (undrafted) return failed([undrafted, queue?.line].filter(Boolean).join("; "));
  const now = await readPr(ws, f, run);
  if (typeof now === "string") return failed(`its state is unread: ${now}`);
  if (now.state !== "OPEN") {
    setFixing(ws, f, undefined);
    return failed(merged(now));
  }
  const body = `Not ready to merge: ${why}\n\n🤖 ${OWN_FOOTER}(https://claude.com/claude-code) via werkmeister pr hold`;
  const comment = await run("gh", ["pr", "comment", url, "--body", body]);
  if (now.isInMergeQueue)
    return failed(
      `${url} is still in the merge queue and can merge: ask the person to take it out. ${queue?.error ?? ""}`,
    );
  if (!now.isDraft) return failed(`${url} is not a draft`);
  const lines = [
    `${f.stem}: on hold, a draft on GitHub: ${why}`,
    ...(queue ? [`  ${queue.line}`] : []),
    mine
      ? readyAgain(f.stem)
      : "  it was already a draft, so it stays one: the person marks it ready",
  ];
  if (comment.code) lines.push(`  the reason is not on the PR: ${comment.stderr.trim()}`);
  return { ok: !comment.code, lines };
}
