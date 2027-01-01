/**
 * Workspace PR lifecycle (docs/workspace-lifecycle.md): per-repo PR files, the
 * pre-PR gate, `werkmeister pr open|status`, the lifecycle state the pane shows,
 * and close-out. The PR files are the only state; GitHub and release tags are
 * read on demand and written back into them.
 *
 * Only re-exports: each command's code is in its own gate_*.ts or pr_*.ts module.
 */

export type { GateCheck, GateResult } from "./gate_files.js";
export { revertAloneCheck, snapshotWip, verifiedNoChange } from "./gate_git.js";
export {
  coveredRows,
  fragmentTouched,
  lockfileTouched,
  mapTouched,
  unmappedFiles,
} from "./gate_mapping.js";
export {
  detachedGaveUp,
  formatGate,
  gatePrs,
  gateRevertOnly,
  gateTests,
  runGate,
  stopGateOnSignal,
} from "./gate_run.js";
export { adoptPr, newPr } from "./pr_adopt.js";
export { closeOut } from "./pr_closeout.js";
export { failedRowExcerpt, mergesFromBase, type PrCallback, type PrView } from "./pr_common.js";
export {
  callbackFields,
  type Deps,
  defaultDeps,
  githubOutage,
  type PrStatus,
} from "./pr_deps.js";
export { openPrs } from "./pr_open.js";
export { pushPrs } from "./pr_push.js";
export { autosquash, rebasePrs } from "./pr_rebase.js";
export {
  abandonWorkspace,
  commitsAhead,
  isPrFileText,
  type Lifecycle,
  lifecycleOf,
  originBase,
  type PrFile,
  parsePrFile,
  prFileDir,
  type Run,
  readPrFiles,
  removalBlockers,
  renderCloseout,
  writePrFields,
} from "./pr_state.js";
export { aheadOfPr, refreshPrStatus } from "./pr_status.js";
export {
  type ReviewThread,
  reviewThreads,
  type ThreadVerdict,
  threadVerdict,
  unresolvedLine,
} from "./pr_threads.js";
export { callbackMessage, failureExcerpt, type WakeEvent, wakeMessage } from "./pr_wake.js";
export {
  claimCallbacks,
  deliverHeadless,
  prPushDir,
  shipMerged,
  watchPrs,
  watchPushedPrs,
} from "./pr_watch.js";
export { waitForHostLoadNow } from "./scheduler_state.js";
export { openTerminalSessions, releaseVscodeSessions } from "./terminal_sessions.js";
