/**
 * werkmeister pr <gate|open|status> [repo] [--json]
 * werkmeister pr adopt <pr-number|url> [repo] | adopt --no-pr "<reason>" [repo]
 * werkmeister pr new <worktree> --slug <slug>
 *
 * The workspace's only way to open a PR (docs/workspace-lifecycle.md). Run
 * from anywhere inside a workspace; `repo` is a code worktree's directory name
 * and limits the action to that repo's PR files; a PR file's name (`werkmeister-why-page`) limits it to that file.
 *   gate    run the pre-PR gate, change nothing; --tests: only its lint and test rows, on the uncommitted tree;
 *           --revert-only: only its revert-alone row (SW-1337)
 *   open    gate each `approved` PR file, push, open the PR, record its URL
 *           gate and open --detach: run outside this session and follow the log (SW-1563)
 *   push    force-push an open PR's rebased branch with a lease (rule 5, SW-717)
 *   rebase  rebase onto origin/<base>, running the registry's regenerate: at each commit (SW-1292)
 *   thread  reply to a review thread on the open PR and resolve it, or --ask and leave it open (SW-1458)
 *   hold    show that the open PR is not ready to merge while a fix is on its way; --done lifts it (SW-1696)
 *   status  record merged / shipped / closed from GitHub and release tags; names unresolved review threads
 *   adopt   write the PR file for a fix that landed outside the workspace
 *   new     after a worktree's PR merged: cut a fresh branch from base and write a draft follow-up PR file
 *   watch   from anywhere: resume each terminal session whose PR merged, shipped or closed
 *           (desktop sessions are the werkmeister mod's)
 *   watch --install | --uninstall   add / remove the 10-minute schedule (launchd on macOS, else crontab)
 */

import {
  adoptPr,
  autosquash,
  gatePrs,
  gateRevertOnly,
  gateTests,
  holdPr,
  newPr,
  openPrs,
  pushPrs,
  rebasePrs,
  refreshPrStatus,
  type ThreadVerdict,
  threadVerdict,
  watchPrs,
} from "werkmeister-core";
import { waitForDocker } from "werkmeister-core/docker";
import { installPrWatchSchedule, uninstallPrWatchSchedule } from "werkmeister-core/machine_setup";
import { findRecordRoot } from "werkmeister-core/pr_guard";
import { defaultDeps, detachedGaveUp, stopGateOnSignal } from "werkmeister-core/pr_lifecycle";
import { error, warn } from "../lib/config.js";
import { followDetached, recordDetached } from "../lib/detach.js";

export async function run(args: Record<string, unknown>): Promise<void> {
  // Only `pr watch` takes --install/--uninstall (SW-186 gave each verb its own flags).
  if (args.install || args.uninstall) {
    if (args.install && args.uninstall) {
      error("Pick one of --install or --uninstall.");
      process.exit(1);
    }
    return print(args.install ? installPrWatchSchedule() : uninstallPrWatchSchedule(), args);
  }
  if (args.action === "watch") return print(await watchPrs({ desktop: false }), args);
  const ws = findRecordRoot(process.cwd());
  if (!ws) {
    error("Not inside a workspace (no .werkmeister/workspace.yml above the current directory).");
    process.exit(1);
  }
  if (args.detach) {
    // Not process.exit: the log's last lines may still be on their way to a pipe.
    process.exitCode = await followDetached(ws, process.argv.slice(2));
    return;
  }
  const detached = recordDetached(ws, process.argv.slice(2));
  // Only a detached run needs its own: it waits longer for capacity (SW-1626).
  const deps = detached ? defaultDeps({ detached }) : undefined;
  const repo = (args.repo as string | null) ?? undefined;
  if (args.action === "thread") {
    const given = (["fixed", "declined", "outdated", "ask"] as const).filter(
      (k) => typeof args[k] === "string",
    );
    const kind = given[0];
    if (!args.thread || given.length !== 1 || !kind) {
      error(
        'Usage: werkmeister pr thread [repo] <thread> --fixed <sha> | --declined "<reason>" | --outdated "<note>" | --ask "<question>"',
      );
      process.exit(1);
    }
    const verdict = { [kind]: args[kind] as string } as ThreadVerdict;
    return print(await threadVerdict(ws, repo, args.thread as string, verdict), args);
  }
  if (args.action === "hold") {
    if (Boolean(args.done) === (typeof args.reason === "string")) {
      error(
        'Usage: werkmeister pr hold [repo] "<what you are fixing>" | werkmeister pr hold [repo] --done',
      );
      process.exit(1);
    }
    const ask = args.done ? ({ done: true } as const) : { reason: args.reason as string };
    return print(await holdPr(ws, repo, ask), args);
  }
  if (args.action === "new" && !(repo && args.slug)) {
    error("Usage: werkmeister pr new <worktree> --slug <slug>");
    process.exit(1);
  }
  if (args.action === "gate" || args.action === "open") {
    if (!detached) remindDetach(args);
    stopGateOnSignal(ws);
    // --revert-only is git alone.
    if (!args.revertOnly) await waitForDocker();
  }
  const result =
    args.action === "adopt"
      ? await adoptPr(ws, {
          pr: (args.pr as string | null) ?? undefined,
          noPr: (args.noPr as string | null) ?? undefined,
          repo,
        })
      : args.action === "new"
        ? await newPr(ws, repo as string, args.slug as string)
        : args.action === "gate"
          ? args.revertOnly
            ? await gateRevertOnly(ws, repo)
            : await (args.tests ? gateTests : gatePrs)(ws, repo, deps)
          : args.action === "open"
            ? await openPrs(ws, repo, deps)
            : args.action === "push"
              ? await pushPrs(ws, repo)
              : args.action === "autosquash"
                ? await autosquash(ws, repo)
                : args.action === "rebase"
                  ? await rebasePrs(ws, repo, undefined, Boolean(args.autosquash))
                  : { ok: true, ...(await refreshPrStatus(ws, undefined, { threads: true })) };
  if (detached && "retry" in result && result.retry)
    result.lines.push(detachedGaveUp(ws, process.argv.slice(2).join(" "), result.lines));
  // SW-527: a bare redirected `pr open > .werkmeister/logs/pr-open.log` has no echo, so the log ends with its own exit line.
  if (args.action === "open" && !args.json)
    result.lines.push(
      `pr open: ${"retry" in result && result.retry ? "retry later, " : ""}exit ${exitOf(result)}`,
    );
  print(result, args);
}

/** SW-1740: an agent's run without --detach ends when its session's background jobs do. A person's terminal is left alone. */
function remindDetach(args: Record<string, unknown>): void {
  // --detach conflicts with --json, and --revert-only takes seconds.
  if (args.json || args.revertOnly || process.env.WERKMEISTER_NO_DETACH_REMINDER) return;
  if (!process.env.CLAUDECODE && process.stdin.isTTY) return;
  const what = [args.action, args.repo, args.tests && "--tests"].filter(Boolean).join(" ");
  const command = `werkmeister pr ${what} --detach`;
  warn(
    `An agent runs this as \`${command}\`: without --detach it stops when the session's jobs do.`,
  );
}

/** 75 (EX_TEMPFAIL) when every failure was a capacity wait: rerun, nothing for a person to answer (SW-668). */
const exitOf = (r: { ok: boolean; retry?: true }) => (r.ok ? 0 : r.retry ? 75 : 1);

function print(
  result: { ok: boolean; lines: string[]; retry?: true },
  args: Record<string, unknown>,
): void {
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else console.log(result.lines.join("\n"));
  if (!result.ok) process.exit(exitOf(result));
}
