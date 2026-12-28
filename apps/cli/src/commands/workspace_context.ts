/**
 * werkmeister workspace context [--json]
 *
 * Print what close-out later writes to context.md / context.json, for the run so far (SW-1090).
 */

import { currentContext, renderContextMd } from "werkmeister-core/context_snapshot";
import { findRecordRoot } from "werkmeister-core/pr_guard";
import { error } from "../lib/config.js";

export async function run(args: Record<string, unknown>): Promise<void> {
  const ws = findRecordRoot(process.cwd());
  if (!ws) {
    error("Not inside a workspace — run this from a workspace folder or below.");
    process.exit(1);
  }
  const snapshot = await currentContext(ws);
  console.log(args["json"] ? JSON.stringify(snapshot, null, 2) : renderContextMd(snapshot));
}
