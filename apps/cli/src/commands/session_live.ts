/**
 * werkmeister internal session-live <dir>
 *
 * Exits 0 and names the holder when workspace <dir> already has a live Claude (or Codex) session, else exits 3.
 * A second line says the session uses no slot: `prs-open` when every PR it needs is open (not a draft) or merged, so
 * it only waits for review (SW-1651); `wave-ended <state>` when they have all merged (or it was abandoned or closed
 * out), so it only waits for the release (SW-1623).
 * Kept for older plugins, whose next-wave start-rest.sh asks it before each launch (SW-1369): the plugin and the CLI
 * update separately. The daemon starts a wave's sessions now (SW-1763). Reads only.
 * 3, not 1: an older CLI without this command also exits 1, and start-rest.sh must not read that as "free".
 */

import * as path from "node:path";

import { sessionLive, slotFreedBy } from "werkmeister-core";

export async function run(args: Record<string, unknown>): Promise<void> {
  const dir = path.resolve(String(args.dir));
  const holder = await sessionLive(dir);
  if (!holder) {
    process.exitCode = 3;
    return;
  }
  console.log(holder);
  const state = await slotFreedBy(dir);
  if (state) console.log(state === "pr-open" ? "prs-open" : `wave-ended ${state}`);
}
