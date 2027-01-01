/** werkmeister eval run|compare: the agent eval harness in packages/werkmeister-eval (SW-1491). */
import * as fs from "node:fs";
import * as path from "node:path";
import { AgentEvalError, allScored, compareResults, readResults, runSuite } from "werkmeister-eval";
import { BUILD_STAMP } from "../lib/build_freshness.js";
import { interruptSignal } from "../lib/interrupt.js";

/** Listed in eval.help.md. 1, an error or bad usage, is the CLI's own. */
export const EXIT = { noLogin: 2, notAllScored: 3, interrupted: 130 } as const;

/** Aborts on Ctrl-C, and on the signals a closed terminal or a supervisor sends. */
function endSignal(): AbortSignal {
  const ended = new AbortController();
  // Claims the signal, so the CLI's default handler leaves the exit to the clean-up here (lib/interrupt.ts).
  process.on("SIGINT", () => {});
  for (const name of ["SIGTERM", "SIGHUP"] as const) process.on(name, () => ended.abort());
  return AbortSignal.any([interruptSignal(), ended.signal]);
}

async function runEval(args: Record<string, unknown>): Promise<void> {
  const root = path.resolve(path.dirname(process.argv[1] as string), "..");
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const signal = endSignal();
  try {
    const { file, results } = await runSuite({
      suite: args.suite as string,
      suitesDir: path.join(root, "dist/eval-suites"),
      build: {
        root,
        version,
        commit: BUILD_STAMP?.sha || "unknown",
        dirty: BUILD_STAMP?.dirty ?? false,
      },
      capUsd: args.cap_usd as number,
      harness: args.harness as string | undefined,
      model: args.model as string | undefined,
      contextStrategy: args.context_strategy as string | undefined,
      repeats: args.repeats as number | undefined,
      taskUsd: args.task_usd as number | undefined,
      timeoutMin: args.timeout_min as number | undefined,
      newSessionAt: args.new_session_at as number[] | undefined,
      out: args.out as string | undefined,
      progress: (line) => console.error(line),
      signal,
    });
    console.log(file);
    if (signal.aborted) process.exitCode = EXIT.interrupted;
    else if (!allScored(results)) process.exitCode = EXIT.notAllScored;
  } catch (e) {
    if (signal.aborted) {
      process.exitCode = EXIT.interrupted;
      return;
    }
    if (!(e instanceof AgentEvalError)) throw e;
    // stderr, since stdout holds only the results file's path.
    console.error(`Error: ${e.message}`);
    process.exitCode = e.code === "EVAL_LOGIN" ? EXIT.noLogin : 1;
  }
}

export async function run(args: Record<string, unknown>): Promise<void> {
  if (args.action === "run") return runEval(args);
  try {
    console.log(compareResults(readResults(args.a as string), readResults(args.b as string)));
  } catch (e) {
    if (!(e instanceof AgentEvalError)) throw e;
    console.error(`Error: ${e.message}`);
    process.exitCode = 1;
  }
}
