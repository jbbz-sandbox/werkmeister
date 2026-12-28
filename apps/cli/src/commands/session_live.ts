/**
 * werkmeister internal session-live <dir>
 *
 * Exits 0 and names the holder when workspace <dir> already has a live Claude (or Codex) session, else exits 3.
 * A second line, `wave-ended <state>`, says its PRs have all merged (or it was abandoned or closed out), so the
 * session only waits for the release and uses no slot (SW-1623).
 * next-wave's start-rest.sh asks it before each launch, for its cap and to confirm a start (SW-1369). Reads only.
 * 3, not 1: an older CLI without this command also exits 1, and start-rest.sh must not read that as "free".
 */

import * as path from "node:path";

import { sessionLive, waveEnded } from "werkmeister-core";

export async function run(args: Record<string, unknown>): Promise<void> {
  const dir = path.resolve(String(args.dir));
  const holder = await sessionLive(dir);
  if (!holder) {
    process.exitCode = 3;
    return;
  }
  console.log(holder);
  const ended = waveEnded(dir);
  if (ended) console.log(`wave-ended ${ended}`);
}
