/**
 * werkmeister machine migrate [--workspaces] [--check]
 *
 * One-shot move of ~/.sandbox to ~/.werkmeister (SW-92). name-check: ignore
 * Repoints every file that carries the old path, then rewrites what the CLI wrote with
 * pre-SW-186 spellings. Safe to re-run; refuses while containers that the move would break are running.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { sandboxHome } from "werkmeister-core/config";
import { migrate } from "werkmeister-core/migrate";
import { Colors, success, warn } from "../lib/config.js";

export async function run(args: Record<string, unknown>): Promise<void> {
  const check = Boolean(args.check);
  const steps = await migrate({ checkOnly: check, workspaces: Boolean(args.workspaces) });
  for (const step of steps) {
    const mark = step.ok
      ? `${Colors.GREEN}✓${Colors.RESET}`
      : step.optional
        ? `${Colors.YELLOW}⚠${Colors.RESET}`
        : `${Colors.RED}✗${Colors.RESET}`;
    console.log(`${mark} ${step.label}: ${step.detail}`);
  }
  // An optional row only warns (e.g. a hand-written root CLAUDE.md, SW-1227), as in `machine setup`.
  if (steps.some((s) => !s.ok && !s.optional)) {
    warn(check ? "Migration would not complete." : "Migration did not complete.");
    process.exit(1);
  }
  // The pre-labels slot file (SW-1075): once here, not on every command.
  if (check) {
    if (fs.existsSync(path.join(sandboxHome(), "slots.json")))
      console.log("slots.json: would remove ~/.werkmeister/slots.json");
  } else {
    await (await import("werkmeister-core/slots")).migrateSlotsJson();
  }
  success(
    check
      ? "Nothing written (--check)."
      : "Migrated: ~/.werkmeister and every workspace use the current spellings.",
  );
}
