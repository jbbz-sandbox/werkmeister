/**
 * How a harness reads a hook's output, for agent_state.ts (SW-1465). No imports: agent_state
 * is imported by harness/sessions.ts and hooks_gen.ts, so a layout here would close a cycle.
 * *hookHarness* is `WERKMEISTER_HOOK_HARNESS`, which a harness's generated hook command sets.
 */

/** Whether a PreToolUse deny may also end the turn (`continue: false`, `stopReason`). */
export function denyMayStopTurn(hookHarness: string | undefined): boolean {
  // Codex fails a PreToolUse hook whose output has continue/stopReason, and the tool then runs.
  return hookHarness !== "codex";
}
