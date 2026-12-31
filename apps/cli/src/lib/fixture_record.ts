import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { FIXTURE_RECORD_BRANCH, type Fixture } from "werkmeister-core/fixture_workspace";
import { gitEnv } from "werkmeister-core/proc";

/**
 * Close-out removes the workspace: put its pushed record back in place, so `--print` shows what
 * close-out wrote (SW-1174). False when the clone failed, so the run can't pass without showing it.
 */
export function restoreRecord(fx: Fixture): boolean {
  if (fs.existsSync(fx.workspace)) return true;
  const origin = path.join(fx.root, "remotes", "o", "ws.git");
  const clone = spawnSync(
    "git",
    ["clone", "-q", "-b", FIXTURE_RECORD_BRANCH, origin, fx.workspace],
    {
      env: gitEnv({ ...process.env, ...fx.env }),
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  if (clone.status === 0) return true;
  console.error("--print: could not restore the record branch close-out pushed");
  // `--print` resolves its paths under it.
  fs.mkdirSync(fx.workspace, { recursive: true });
  return false;
}
