/**
 * werkmeister internal session-live <dir>
 *
 * Exits 0 and names the holder when workspace <dir> already has a live Claude (or Codex) session, else exits 3.
 * next-wave's start-rest.sh asks it before each launch, for its cap and to confirm a start (SW-1369). Reads only.
 * 3, not 1: an older CLI without this command also exits 1, and start-rest.sh must not read that as "free".
 */

import * as path from "node:path";

import { sessionLive } from "werkmeister-core";

export async function run(args: Record<string, unknown>): Promise<void> {
  const holder = await sessionLive(path.resolve(String(args.dir)));
  if (holder) console.log(holder);
  else process.exitCode = 3;
}
