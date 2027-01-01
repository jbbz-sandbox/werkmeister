/** `werkmeister pr open`: gates, pushes and opens a GitHub pull request for each approved PR file. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { dotDir } from "./config.js";
import { logsDir } from "./dot_dir.js";
import { formatGate, runGate } from "./gate_run.js";
import { eachIssue, moveIssue } from "./issue_status.js";
import { issueRefsOf } from "./issue_tracker.js";
import {
  DRAFT_HOLD,
  draftLine,
  fixtureSkipsPush,
  GITHUB_HINT,
  PR_LOCK_BUSY,
  type PrView,
  PUSH_RETRY_MS,
  pushWithRetry,
  recordPrEvent,
  selectFiles,
  TRANSIENT_PUSH,
  withPrLock,
  withTracking,
} from "./pr_common.js";
import { type Deps, defaultDeps } from "./pr_deps.js";
import { readPrFiles, statusOf, writePrFields } from "./pr_state.js";
import { threadLines } from "./pr_threads.js";
import { repoDir } from "./workspace_layout.js";
import { loadConfigFile } from "./workspace_prompts.js";

/**
 * Opens a GitHub pull request for each PR file a person has set to
 * `status: approved` (or only one), the same pass `werkmeister pr open` makes.
 * Each one must pass the gate (see {@link gatePrs}) first. Runs in-process and
 * calls `git` and `gh`. It has side effects: it pushes the branch, creates the
 * PR (or reuses one already open for the branch), writes the URL into the PR
 * file, moves the issue to In Review, commits the record, and stops the
 * workspace's containers once every PR is open.
 *
 * @param ws - The workspace folder's absolute path, e.g. from {@link resolveWorkspaceDir}.
 * @param only - A PR file's name without `pr-` and `.md`, or a code worktree's
 *   folder name, to open just that one.
 * @param deps - The services it uses; leave it at its default.
 * @returns `ok`, false when any PR failed its gate or could not be pushed or
 *   opened; `lines`, the report to print, including each PR's URL; and
 *   `retry`, set when every failure was the machine being too busy or low on
 *   memory, so running it again later may pass.
 * @throws {@link WorkspaceError} when no PR file matches or none is approved.
 *
 * @example
 * ```ts
 * import { openPrs, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const { ok, lines } = await openPrs(await resolveWorkspaceDir("my-workspace"));
 * console.log(lines.join("\n"));
 * if (!ok) process.exitCode = 1;
 * ```
 */
export async function openPrs(
  ws: string,
  only?: string,
  deps: Deps = defaultDeps(),
): Promise<{
  /** False when any PR failed its gate or could not be opened. */
  ok: boolean;
  /** The report to print, per PR file. */
  lines: string[];
  /** Set when every failure was a capacity wait (load or memory): rerun later; the command exits 75. */
  retry?: true;
}> {
  const all = readPrFiles(ws);
  const files = selectFiles(ws, all, only, (f) => statusOf(f) === "approved");
  const lines: string[] = [];
  let ok = true;
  let retryOnly = true;
  const opened: string[] = [];
  for (const f of files) {
    const branch = String(f.fm["branch"] ?? "");
    // GitHub deletes a merged PR's branch; pushing the same name again recreates it (SW-98).
    const used = all.find(
      (g) =>
        g !== f &&
        g.dir === f.dir &&
        String(g.fm["branch"] ?? "") === branch &&
        ["merged", "shipped", "closed"].includes(statusOf(g)),
    );
    if (used) {
      ok = retryOnly = false;
      lines.push(
        `${f.stem}: branch ${branch} was already used by ${used.stem} (${statusOf(used)}) — cut a new one with \`werkmeister pr new ${f.dir} --slug <slug>\``,
      );
      continue;
    }
    const g = await runGate(ws, f, deps, { rebase: true, reuse: true });
    lines.push(...formatGate(f.stem, g));
    if (!g.ok) {
      ok = false;
      if (!g.retry) retryOnly = false;
      continue;
    }
    const dir = repoDir(ws, f.dir);
    const push = (await fixtureSkipsPush(dir, deps))
      ? null
      : await pushWithRetry(dir, branch, deps);
    if (!push) lines.push(`${f.stem}: push skipped (fixture)`);
    else if (push.code !== 0) {
      ok = retryOnly = false;
      lines.push(`${f.stem}: push failed — ${push.stderr.trim()}`);
      if (TRANSIENT_PUSH.test(push.stderr)) lines.push(`  ${GITHUB_HINT}`);
      const outage = await deps.githubStatus?.();
      if (outage) lines.push(`  ${outage}`);
      continue;
    }
    const existing = await deps.run(
      "gh",
      [
        "pr",
        "list",
        "--repo",
        f.fm["repo"] as string,
        "--head",
        branch,
        "--state",
        "open",
        "--json",
        "url,isDraft",
        "--jq",
        ".[0] // empty | .url, .isDraft",
      ],
      dir,
    );
    const [foundUrl = "", foundDraft] =
      existing.code === 0 ? existing.stdout.trim().split("\n") : [];
    let url = foundUrl;
    const reusedDraft = foundDraft === "true";
    // A fresh PR has no review threads yet; one already open may be held at the queue by them (SW-1458).
    const reusedPr = !!url;
    // A draft can't be merged, so a step outside the code can't be skipped by an early merge (SW-461).
    const hold = String(f.fm["hold"] ?? "").trim();
    let held = false;
    if (!url) {
      const bodyFile = path.join(
        fs.mkdtempSync(path.join(os.tmpdir(), "werkmeister-pr-")),
        "body.md",
      );
      fs.writeFileSync(bodyFile, hold ? `Don't merge until: ${hold}\n\n${f.body}` : f.body);
      const created = await deps.run(
        "gh",
        [
          "pr",
          "create",
          "--repo",
          f.fm["repo"] as string,
          "--base",
          String(f.fm["base"] ?? "main"),
          "--head",
          branch,
          "--title",
          f.title,
          "--body-file",
          bodyFile,
          ...(hold ? ["--draft"] : []),
        ],
        dir,
      );
      fs.rmSync(path.dirname(bodyFile), { recursive: true, force: true });
      held = !!hold;
      url = created.stdout.trim().split("\n").pop() ?? "";
      if (created.code !== 0 || !url.startsWith("http")) {
        ok = retryOnly = false;
        lines.push(
          `${f.stem}: gh pr create failed — ${created.stderr.trim() || created.stdout.trim()}`,
        );
        const outage = await deps.githubStatus?.();
        if (outage) lines.push(`  ${outage}`);
        continue;
      }
    }
    const session = await deps.session(ws);
    // SW-1051: the first of two racing opens flips `approved` to `open`; the other sees that and records nothing.
    const first = await withPrLock(ws, deps, async () => {
      const now = readPrFiles(ws).find((p) => p.path === f.path);
      if (now && statusOf(now) !== "approved") return false;
      writePrFields(f, {
        status: "open",
        url,
        ...(g.release && { release: g.release }),
        ...(reusedDraft && !hold && { hold: DRAFT_HOLD }),
        ...session,
        // Marks where review news starts, so a review before the first pr watch pass still wakes.
        notified_review: new Date().toISOString(),
      });
      return true;
    });
    if (!first) {
      if (first === undefined) ok = false; // busy is a wait, so retryOnly stays: exit 75
      lines.push(
        `${f.stem}: ${first === undefined ? `${PR_LOCK_BUSY}; rerun pr open` : `already opened ${url}`}`,
      );
      continue;
    }
    const prView = await deps.run("gh", ["pr", "view", url, "--json", "createdAt"], dir);
    let createdAt: string | undefined;
    try {
      createdAt = (JSON.parse(prView.stdout) as PrView).createdAt;
    } catch {
      // A failed or empty view only costs the metric (SW-779).
    }
    recordPrEvent(ws, "pr.open", url, createdAt);
    opened.push(path.relative(ws, f.path));
    lines.push(`${f.stem}: open ${url}`);
    if (reusedPr) lines.push(...(await threadLines(f, deps)).map((l) => `  ${l}`));
    if (held)
      lines.push(
        `  hold: opened as a draft — run gh pr ready ${url} and empty \`hold:\` in the PR file once: ${hold}`,
      );
    else if (reusedDraft) lines.push(draftLine(url));
    else if (hold)
      lines.push(
        `  hold: not applied, the PR was already open — run gh pr ready --undo ${url} to make it a draft`,
      );
    // Squash and rebase rewrite SHAs, so a blame-ignore entry added here would match nothing on base.
    const ignored = await deps.run("git", [
      "-C",
      dir,
      "diff",
      `origin/${String(f.fm["base"] ?? "main")}...HEAD`,
      "--",
      ".git-blame-ignore-revs",
    ]);
    if (/^\+[0-9a-f]{7,40}\b/m.test(ignored.stdout))
      lines.push(
        "  warning: this branch adds a SHA to .git-blame-ignore-revs — merge with a merge commit, not squash or rebase, and say so at the top of the PR body",
      );
    const wsCfg = loadConfigFile(ws, null);
    // A follow-up can open after the issue is Done; Done stays, the comment links the fix.
    const followUp = all.some((g) => g !== f && g.dir === f.dir);
    const moved = await eachIssue(issueRefsOf(wsCfg), (ref) =>
      withTracking(wsCfg, ref, deps, ({ tracker, statuses }) =>
        moveIssue(tracker, ref, "in_review", statuses, {
          comment: `${followUp ? "Follow-up PR" : "PR"} opened: ${url}`,
          ...(followUp ? { alwaysComment: true } : {}),
        }),
      ),
    );
    if (moved) lines.push(`  issue ${moved}`);
  }
  if (opened.length) {
    // SW-437: pr open starts no watcher; say what will wake a terminal session.
    const w = deps.prWatch();
    const events = await deps.pushedEvents?.();
    // Whether the App covers this repo is not known here, so the line names the condition.
    const covered = "(for a repo the GitHub App is installed on)";
    lines.push(
      w.installed
        ? `pr watch: scheduled (${w.where}, every 10 min; log ${w.logFile}); ${events ? `the schedule and pushed GitHub events will wake a terminal session ${covered}` : "only the schedule will wake a terminal session"}`
        : events
          ? `pr watch: pushed GitHub events will wake a terminal session ${covered}; the 10-minute schedule, the backup, is not installed. Run \`werkmeister pr watch --install\``
          : "pr watch: NOT scheduled; a failing check or a conflict will not wake a terminal session. Run `werkmeister pr watch --install`",
    );
    // SW-401: the gate and pr-open logs are the evidence behind the PR file; keep them on the record,
    // with the gate run counts (SW-778): one per PR file, and an older workspace's single `gate-runs` (SW-1001).
    // Only files that exist: `git add` fails on a pathspec that matches nothing.
    // The loose logs too: a workspace initialised before SW-1091 still writes them beside the state.
    const logs = [
      ...fs
        .readdirSync(dotDir(ws), { withFileTypes: true })
        .filter(
          (e) =>
            e.isFile() &&
            (/^gate-.*\.log$/.test(e.name) ||
              e.name === "pr-open.log" ||
              e.name.startsWith("gate-runs")),
        )
        .map((e) => path.join(".werkmeister", e.name)),
      ...(fs.existsSync(logsDir(ws)) ? fs.readdirSync(logsDir(ws), { withFileTypes: true }) : [])
        .filter((e) => e.isFile())
        .map((e) => path.join(".werkmeister", "logs", e.name)),
    ];
    const record = () => deps.commitRecord(ws, "chore: record opened PR(s)", [...opened, ...logs]);
    let rec = await record();
    // SW-1377: the record push meets the same one-off SSH failures as the code push (SW-410): retry once.
    const transient = () => !rec.ok && TRANSIENT_PUSH.test(rec.message);
    if (transient()) {
      await deps.sleep(PUSH_RETRY_MS[0]);
      rec = await record();
    }
    lines.push(
      transient()
        ? `${rec.message}\n  (retried once; close-out, werkmeister workspace close, pushes the record branch: nothing to do now)`
        : rec.message,
    );
  }
  // A failed file still needs the containers to be fixed and re-gated.
  if (ok && opened.length) lines.push(await deps.stop(ws, "`pr open`, once the PR was open"));
  return { ok, lines, ...(!ok && retryOnly && { retry: true as const }) };
}
