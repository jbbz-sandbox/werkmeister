/**
 * What an open PR owes the session that opened it: the events a watch pass finds
 * (a failed check, a review, a conflict, CI that never started) and the message text for them.
 */

import * as path from "node:path";

import { ciNeverStarted, startCiCommands } from "./ci_start.js";
import {
  AFTER_REVIEW,
  FAILED_RUN,
  FAILED_STATUS,
  FAILING_TEST,
  fetchBase,
  handRebaseSteps,
  type PrView,
} from "./pr_common.js";
import type { Deps } from "./pr_deps.js";
import { OWN_FOOTER, readyAgain } from "./pr_hold.js";
import { type PrFile, reason, reviewAsks } from "./pr_state.js";
import { type ReviewThread, reviewThreads } from "./pr_threads.js";
import { stripAnsi } from "./tool_bins.js";
import { repoDir } from "./workspace_layout.js";

export function callbackMessage(status: string, url: string, release?: string): string | null {
  if (status === "merged")
    return `PR ${url} merged. Run \`werkmeister pr status\`, then follow the workspace router.`;
  if (status === "shipped")
    return `PR ${url} shipped${release && release !== "none" ? ` in ${release}` : ""}. Ask the person whether to run \`werkmeister workspace close\`.`;
  if (status === "closed") return `PR ${url} was closed. Report it to the person.`;
  return null;
}

// SW-160: While a PR is open, a pass also wakes its session on a failed check, a review, a conflict or CI that never
// started, claimed in `notified_checks` / `notified_queue` / `notified_review` / `notified_conflict` / `notified_no_ci`.

export type WakeEvent =
  | { kind: "check"; name: string; cause: string }
  | { kind: "review"; quote: string; repo?: string; threads?: ReviewThread[] }
  | { kind: "conflict"; base: string; moved: string; dir: string; branch: string; head: string }
  | { kind: "no-ci"; head: string; minutes: number; dir: string; base: string; retried: boolean };

// How a comment that asks for nothing starts: a CI report (ci.yml's coverage-comment job), and the review bot
// graphify-labs' notice that its free reviews are used up (SW-1718). At the start only: a real review can carry the notice.
const QUIET_MARKERS = ["<!-- werkmeister:quiet", "<!-- graphify-review-cap-notice"];
const LOG_TIME = /^\d{4}-\d\d-\d\dT[\d:.]+Z ?/;
// By line shape, as FAILING_TEST: a passing or skipped test's name can hold "fail" or "error" (SW-1746).
const PASSING_TEST = /^\s*(?:\S+:\s+)?(?:ok \d+\b|[✓✔﹣] |# Subtest:|[#ℹ] fail 0\b)/;

/** *lines* from the output of the step that failed first: a whole job's log starts with the steps that passed. */
function fromFailedStep(lines: string[]): string[] {
  const failedAt = lines.findIndex((l) => l.startsWith("##[error]"));
  if (failedAt < 0) return lines;
  let step = failedAt;
  while (step >= 0 && !lines[step]?.startsWith("##[group]Run ")) step--;
  // The group holds the step's own script and env, which can name errors too.
  const output = step < 0 ? -1 : lines.indexOf("##[endgroup]", step);
  return output < 0 || output > failedAt ? lines : lines.slice(output + 1);
}

/**
 * The failed tests, the failed step's error lines, then the others, 20 at most, of a job's log: `gh run view --log-failed`'s
 * `<job>\t<step>\t<time> <text>` per line, or the API's `<time> <text>`.
 */
export function failureExcerpt(log: string): string {
  const lines = stripAnsi(log)
    .split(/\r?\n/)
    .map((l) => (LOG_TIME.test(l) ? l : l.split("\t").slice(2).join("\t") || l))
    .map((l) => l.replace(LOG_TIME, ""));
  const plain = (from: string[]) => from.map((l) => l.replace(/^##\[error\]/, "error: "));
  const text = (from: string[]) =>
    plain(from)
      .filter((l) => l.trim() && !/\bwarn(ing)?\b/i.test(l) && !/^##\[(end)?group\]/.test(l))
      .filter((l) => !PASSING_TEST.test(l));
  const errorsIn = (from: string[]) =>
    text(from).filter((l) => !FAILING_TEST.test(l) && /error|fail|✖|not ok|assert/i.test(l));
  const failed = plain(lines).filter((l) => FAILING_TEST.test(l));
  // The rest stays, after the failed step's own errors: the cause can be above that step (SW-1746).
  const found = [...new Set([...failed, ...errorsIn(fromFailedStep(lines)), ...errorsIn(lines)])];
  return (found.length ? found.slice(0, 20) : text(lines).slice(-20)).join("\n");
}

const indent = (s: string) =>
  s
    .split("\n")
    .map((l) => `    ${l}`)
    .join("\n");

// SW-494: a merge from the base leaves GitHub unable to rebase-merge, and the agent can't force-push.
const conflictSteps = (e: Extract<WakeEvent, { kind: "conflict" }>) =>
  [
    `  Rebase, never merge ${e.base} in (GitHub can't rebase-merge a branch with a merge from its base):`,
    // SW-1292: pr rebase also regenerates the repo's generated files at each rebased commit.
    `    git -C ${e.dir} fetch origin ${e.base}`,
    `    werkmeister pr rebase ${path.basename(e.dir)}`,
    "  It regenerates a generated file (a snapshot) at each commit with the repo's registry regenerate:. If it stops on a conflict it aborts and names the files. Then, or if the command is refused:",
    indent(handRebaseSteps(e.dir, e.base)),
    // SW-890: the lease is the head this wake saw (conflict_head), so a fetch can't move it.
    "  Then push it (a lease on the PR head this message saw; refuses anything but this workspace's own clean branch):",
    `    werkmeister pr push ${path.basename(e.dir)}`,
    // SW-1225: an allow rule matches only when every segment does; any other segment sends the line to the classifier.
    "  Run it exactly like that, from the workspace root: no cd && or pipe. Any extra segment sends the line to auto mode's classifier, which can refuse it as a force-push.",
    `  and, ${AFTER_REVIEW}, rerun the gate's tests.`,
  ].join("\n");

const startCiSteps = (e: Extract<WakeEvent, { kind: "no-ci" }>) => {
  const c = startCiCommands(e.dir, e.base);
  return [
    "  Start it by pushing a new head; pushing the same commit again starts nothing:",
    `    ${c.fetch}`,
    `    ${c.rebase}`,
    '  If it says "not clean", commit that work first: the amend below would fold staged edits into the last commit.',
    '  If it says "nothing to rebase", or you can\'t run it, make the new head this way instead:',
    `    ${c.amend}`,
    "  Then push it, from the workspace root, exactly as written (no cd, && or pipe):",
    `    ${c.push}`,
  ].join("\n");
};

// SW-1458: the queue refuses a PR with an unresolved thread, outdated ones included.
const threadSteps = (e: Extract<WakeEvent, { kind: "review" }>) =>
  e.threads?.length
    ? [
        "",
        "  Unresolved threads (main requires every one resolved before the queue takes the PR):",
        ...e.threads.map((t) => `    ${t.url}  thread ${t.id}${t.isOutdated ? " (outdated)" : ""}`),
        "  After you address each, from the workspace root:",
        `    werkmeister pr thread ${e.repo} <thread> --fixed <sha>             the pushed commit that fixed it`,
        `    werkmeister pr thread ${e.repo} <thread> --declined "<why>"        a false positive or out of scope`,
        `    werkmeister pr thread ${e.repo} <thread> --outdated "<what changed>"  outdated, the code it pointed at is gone`,
        `    werkmeister pr thread ${e.repo} <thread> --ask "<question>"        needs the person; stays open for /check-in`,
      ].join("\n")
    : "";

// SW-1696: PRs merged while the fix was still local, since nothing on them said it was coming.
const holdSteps = (events: WakeEvent[]) => {
  const repo = events.find((e) => e.kind === "review" && e.repo) as { repo?: string } | undefined;
  return [
    "",
    "  If it needs a code change, first show that the PR is not ready to merge, from the workspace root:",
    `    werkmeister pr hold ${repo?.repo ? `${repo.repo} ` : ""}"<what you are fixing>"`,
    readyAgain(repo?.repo),
    "  A pr push for something else first (a rebase, a failed check) also marks it ready: then run pr hold again.",
  ].join("\n");
};

/** One message for every new event on a PR; each block opens with SW-160's sentence. */
export function wakeMessage(url: string, events: WakeEvent[]): string {
  const blocks = [
    ...events.flatMap((e) =>
      e.kind === "check"
        ? [`check ${e.name} failed on PR ${url}, fix it.\n  Cause:\n${indent(e.cause)}`]
        : [],
    ),
    ...(events.some((e) => e.kind === "review")
      ? [
          `address the review on PR ${url}:\n${events
            .flatMap((e) => (e.kind === "review" ? [indent(e.quote)] : []))
            .join(
              "\n",
            )}${holdSteps(events)}${events.map((e) => (e.kind === "review" ? threadSteps(e) : "")).join("")}`,
        ]
      : []),
    ...events.flatMap((e) =>
      e.kind === "conflict"
        ? [
            `PR ${url} conflicts with ${e.base}, resolve it.${e.moved ? `\n  Base moved:\n${indent(e.moved)}` : ""}\n${conflictSteps(e)}`,
          ]
        : [],
    ),
    ...events.flatMap((e) =>
      e.kind === "no-ci"
        ? [
            e.retried
              ? `CI never started on ${e.head} (PR ${url}) either: a new head did not help, so don't push another.\n  Ask the person to check that Actions is on and up (https://www.githubstatus.com) and that the last commit's message has no [skip ci].`
              : `CI never started on ${e.head} (PR ${url}): ${e.minutes} min after the push GitHub has no workflow run, check or status for it.\n${startCiSteps(e)}`,
          ]
        : [],
    ),
  ];
  const toPush = events.some((e) => e.kind !== "no-ci" || !e.retried);
  return `${blocks.join("\n\n")}\n\nFollow the workspace router${toPush ? "; push the fix to the PR's branch" : ""}.`;
}

/** The first lines of a comment; when that isn't all of it, says so with *full*, the command that prints it (SW-1691). */
const quoteOf = (author: string | undefined, body: string, full: string, where = "") => {
  const all = body.trim();
  const shown = all
    .split("\n")
    .slice(0, 5)
    .map((l) => l.slice(0, 200))
    .join("\n");
  const note = shown === all ? "" : `\n(shortened; the full comment: ${full})`;
  return `${author ?? "someone"}${where ? ` on ${where}` : ""}: ${(shown + note).replaceAll("\n", "\n  ")}`;
};

/** The events on an open PR that its `notified_*` fields haven't claimed, and the fields that claim them. */
export async function wakeEvents(
  ws: string,
  f: PrFile,
  view: PrView,
  deps: Deps,
): Promise<{
  events: WakeEvent[];
  claim: Record<string, string | undefined>;
  lines: string[];
  /** `review_asks` ids whose thread now reads resolved: dropped at write time, so an ask added meanwhile stays. */
  resolvedAsks: string[];
}> {
  const events: WakeEvent[] = [];
  const claim: Record<string, string | undefined> = {};
  const lines: string[] = [];
  const repo = String(f.fm["repo"] ?? "");

  const head = view.headRefOid ?? "";
  const [seenSha, seenNames = ""] = reason(f.fm["notified_checks"]).split(": ");
  const announced = new Set(seenSha === head ? seenNames.split(", ").filter(Boolean) : []);
  const failing = (view.statusCheckRollup ?? []).filter((c) =>
    c.__typename === "StatusContext"
      ? FAILED_STATUS.has(c.state ?? "")
      : FAILED_RUN.has(c.conclusion ?? ""),
  );
  for (const c of failing) {
    const name = c.name ?? c.context ?? "";
    if (!name || announced.has(name)) continue;
    announced.add(name);
    const link = c.detailsUrl ?? c.targetUrl ?? "";
    const job = /\/actions\/runs\/\d+\/job\/(\d+)/.exec(link)?.[1];
    // The second: while other jobs of the run still go, `run view` has no log, but the finished job's own is there (SW-1746).
    const reads = [
      ["run", "view", "--job", job ?? "", "--log-failed", "--repo", repo],
      ["api", `repos/${repo}/actions/jobs/${job}/logs`],
    ];
    let cause = "";
    for (const read of job ? reads : []) {
      const log = await deps.run("gh", read);
      cause = log.code === 0 ? failureExcerpt(log.stdout) : "";
      if (cause) break;
    }
    events.push({ kind: "check", name, cause: cause || `see ${link}` });
  }
  if (events.length) claim["notified_checks"] = `${head}: ${[...announced].sort().join(", ")}`;

  // Queue runs sit on gh-readonly-queue/<base>/pr-<N>-<sha>, never in the head's rollup (SW-454).
  // shortcut: the newest 30 merge_group runs; a busy queue can push the PR's out, page if that shows up.
  const queue = await deps.run("gh", [
    "run",
    "list",
    "--repo",
    repo,
    "--event",
    "merge_group",
    "--json",
    "databaseId,headBranch,headSha,conclusion,workflowName,url",
    "-L",
    "30",
  ]);
  if (queue.code !== 0) lines.push(`${f.stem}: merge queue runs unread — ${queue.stderr.trim()}`);
  const prefix = `gh-readonly-queue/${view.baseRefName ?? String(f.fm["base"] ?? "main")}/pr-${view.number}-`;
  const runs =
    queue.code === 0
      ? (
          JSON.parse(queue.stdout || "[]") as Array<{
            databaseId?: number;
            headBranch?: string;
            headSha?: string;
            conclusion?: string;
            workflowName?: string;
            url?: string;
          }>
        ).filter((r) => r.headBranch?.startsWith(prefix))
      : [];
  // One queue entry can run several merge_group workflows: judge them all, on its commit.
  const entry = runs[0]?.headSha ?? "";
  if (entry && entry !== reason(f.fm["notified_queue"])) {
    // gh run list spells conclusions in lower case; the rollup in upper.
    const failed = runs.filter(
      (r) => r.headSha === entry && FAILED_RUN.has((r.conclusion ?? "").toUpperCase()),
    );
    for (const r of failed) {
      const id = String(r.databaseId ?? "");
      const log = await deps.run("gh", ["run", "view", id, "--log-failed", "--repo", repo]);
      const cause = log.code === 0 ? failureExcerpt(log.stdout) : "";
      events.push({
        kind: "check",
        name: `merge queue (${r.workflowName ?? "CI"})`,
        cause: cause || `see ${r.url}`,
      });
    }
    if (failed.length) claim["notified_queue"] = entry;
  }

  const inline = await deps.run("gh", [
    "api",
    `repos/${repo}/pulls/${view.number}/comments`,
    "--paginate",
  ]);
  if (inline.code !== 0)
    lines.push(`${f.stem}: inline review comments unread — ${inline.stderr.trim()}`);
  const fullOf = (list: "reviews" | "comments", id = "") =>
    `gh pr view ${f.fm["url"]} --json ${list} --jq '.${list}[] | select(.id == "${id}") | .body'`;
  const items = [
    ...(view.reviews ?? [])
      .filter((r) => r.state === "CHANGES_REQUESTED" || (r.state === "COMMENTED" && r.body?.trim()))
      .map((r) => ({
        at: r.submittedAt ?? "",
        body: r.body ?? "",
        quote: quoteOf(r.author?.login, r.body || "requested changes", fullOf("reviews", r.id)),
      })),
    ...(view.comments ?? []).map((c) => ({
      at: c.createdAt ?? "",
      body: c.body ?? "",
      quote: quoteOf(c.author?.login, c.body ?? "", fullOf("comments", c.id)),
    })),
    ...(inline.code === 0
      ? (JSON.parse(inline.stdout || "[]") as Array<{
          id?: number;
          user?: { login?: string };
          body?: string;
          path?: string;
          line?: number | null;
          created_at?: string;
        }>)
      : []
    ).map((c) => ({
      at: c.created_at ?? "",
      body: c.body ?? "",
      quote: quoteOf(
        c.user?.login,
        c.body ?? "",
        `gh api repos/${repo}/pulls/comments/${c.id} --jq .body`,
        `${c.path}${c.line ? `:${c.line}` : ""}`,
      ),
    })),
  ]
    .filter(
      (i) =>
        i.at &&
        !i.body.includes(OWN_FOOTER) &&
        !QUIET_MARKERS.some((marker) => i.body.startsWith(marker)),
    )
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const newest = items.at(-1)?.at;
  const since = reason(f.fm["notified_review"]);
  const fresh = since ? items.filter((i) => Date.parse(i.at) > Date.parse(since)) : [];
  const asks = reviewAsks(f);
  const threads =
    fresh.length || asks.length ? await reviewThreads(String(f.fm["url"] ?? ""), deps) : null;
  if (typeof threads === "string") lines.push(`${f.stem}: review threads unread — ${threads}`);
  const read = threads && typeof threads !== "string" ? threads.threads : null;
  // A question the person answered on GitHub, or that the session resolved since, stops being a check-in item.
  const resolvedAsks = read
    ? asks.filter((a) => read.some((t) => t.id === a.id && t.isResolved)).map((a) => a.id)
    : [];
  // A PR opened before SW-160 has no mark: its old comments are history, not news.
  if (!since) claim["notified_review"] = newest ?? new Date().toISOString();
  else if (fresh.length) {
    const shown = fresh.slice(0, 3).map((i) => i.quote);
    if (fresh.length > 3) shown.push(`… and ${fresh.length - 3} more`);
    const open = read?.filter((t) => !t.isResolved) ?? [];
    events.push({
      kind: "review",
      quote: shown.join("\n"),
      repo: f.dir,
      ...(open.length && { threads: open }),
    });
    claim["notified_review"] = newest;
  }

  const flagged = reason(f.fm["notified_conflict"]) === "true";
  // A conflict flagged before SW-890 has no conflict_head: wake again so `pr push` has one.
  const headless = !reason(f.fm["conflict_head"]) && !!view.headRefOid;
  if (view.mergeable === "CONFLICTING" && (!flagged || headless)) {
    const base = view.baseRefName ?? String(f.fm["base"] ?? "main");
    const dir = repoDir(ws, f.dir);
    const fetched = await fetchBase(dir, base, deps);
    const log =
      fetched.code === 0
        ? await deps.run("git", ["-C", dir, "log", "--oneline", "-10", `HEAD..origin/${base}`])
        : null;
    events.push({
      kind: "conflict",
      base,
      moved: log?.code === 0 ? log.stdout.trim() : "",
      dir,
      branch: String(f.fm["branch"] ?? ""),
      head: view.headRefOid ?? "",
    });
    claim["notified_conflict"] = "true";
    // SW-890: `pr push` leases on the head the wake saw, not on whatever the agent fetched since.
    claim["conflict_head"] = view.headRefOid || undefined;
  } else if (view.mergeable === "MERGEABLE" && flagged) {
    // conflict_head stays: the rebase makes it mergeable before a re-push; a stale head only refuses.
    claim["notified_conflict"] = undefined;
  }

  // Each new head this wake asks for is a new SHA, so once per head alone would push forever while CI can't start:
  // the second head without CI goes to the person (`<sha> retried`), then nothing until CI runs again.
  const [noCiHead, retried] = reason(f.fm["notified_no_ci"]).split(" ");
  if (noCiHead && view.statusCheckRollup?.length) claim["notified_no_ci"] = undefined;
  else if (noCiHead !== head && !retried) {
    const dir = repoDir(ws, f.dir);
    // A failed read is already in this pass's status lines; unclaimed, the next pass asks again.
    const noCi = await ciNeverStarted(dir, f, view, deps.run);
    if (noCi && typeof noCi !== "string") {
      const base = view.baseRefName ?? "main";
      events.push({ kind: "no-ci", ...noCi, dir, base, retried: !!noCiHead });
      claim["notified_no_ci"] = noCiHead ? `${head} retried` : head;
    }
  }

  return { events, claim, lines, resolvedAsks };
}
