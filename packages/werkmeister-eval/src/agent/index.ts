/** The package's entry point: the agent eval harness (SW-1491). The standards-delivery suite runs as its own bundles. */
export { compareResults } from "./compare.js";
export { AgentEvalError, type AgentEvalErrorCode } from "./errors.js";
export type { Build } from "./fixture.js";
export { type EvalResults, readResults, type TaskResult } from "./results.js";
export { allScored, DEFAULTS, type RunOptions, runSuite } from "./run.js";
