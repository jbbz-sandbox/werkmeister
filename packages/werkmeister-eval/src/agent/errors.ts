export type AgentEvalErrorCode =
  | "EVAL_SUITE"
  | "EVAL_LOGIN"
  | "EVAL_HARNESS"
  | "EVAL_USAGE"
  | "EVAL_RESULTS";

/** A failure a person can act on, told apart by `code`. */
export class AgentEvalError extends Error {
  constructor(
    message: string,
    readonly code: AgentEvalErrorCode,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "AgentEvalError";
  }
}
