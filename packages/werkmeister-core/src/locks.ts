/**
 * Cross-process file locking for werkmeister.
 *
 * Provides a simple advisory lock to prevent race conditions when multiple
 * `werkmeister feature up` / `werkmeister feature down` commands run concurrently.  All lock files
 * live under `~/.werkmeister/locks/`.
 *
 * Usage:
 *
 *     import { sandboxLock } from "./locks.js";
 *
 *     await sandboxLock("slots", () => {
 *       const data = readSlots();
 *       // ... mutate ...
 *       writeSlots(data);
 *     });
 *
 * The lock is automatically released when the callback returns (even on
 * exceptions; async callbacks release when the returned promise settles).
 * The wait between retries awaits a timer, so a holder in the same process
 * that is suspended at an await can still run and release (SW-183).
 *
 * ponytail: Node has no fcntl.flock, so this uses a PID-stamped lock file,
 * hard-linked into place so it is never seen empty, instead. Unlike flock, a crashed holder leaves the file behind — we
 * compensate by probing the recorded PID and stealing locks whose holder is
 * dead. Swap in a real flock binding only if the PID probe ever proves
 * insufficient.
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { sandboxHome } from "./config.js";

const lockDir = () => path.join(sandboxHome(), "locks");

// Poll interval (seconds) for the retry loop.
const _RETRY_INTERVAL = 0.1;

// How long another PID namespace's lock is kept before it is stolen: its PID can't be probed here.
const FOREIGN_LOCK_TTL_MS = 10 * 60 * 1000;

/**
 * True when the lock's holder is gone. The file holds `<pid>\n<hostname>`: PIDs are per namespace and a
 * container (own hostname) shares this lock directory with the host, so a holder from another hostname is
 * judged by the file's age instead (SW-1363); `sandboxLock` keeps a held lock's mtime fresh, and
 * `tryLockSync` holds only for a sync call. A file with no hostname (an older writer) counts as this host's.
 */
function holderIsDead(lockPath: string): boolean {
  let pid: number;
  let host: string | undefined;
  let mtimeMs: number;
  try {
    const [pidText = "", hostText] = fs.readFileSync(lockPath, "utf8").split("\n");
    pid = Number.parseInt(pidText.trim(), 10);
    host = hostText?.trim() || undefined;
    mtimeMs = fs.statSync(lockPath).mtimeMs;
  } catch {
    return false; // vanished or unreadable — let the acquire loop retry
  }
  if (!Number.isInteger(pid) || pid <= 0) {
    return true; // corrupt lock file: no live holder can own it
  }
  if (host !== undefined && host !== os.hostname()) {
    return Date.now() - mtimeMs > FOREIGN_LOCK_TTL_MS;
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** Try to create the lock file exclusively; returns true on success. */
function tryAcquire(lockPath: string): boolean {
  // Link a file that already holds the PID: an open-then-write lock is briefly empty, and a
  // contender reading it then takes it for corrupt and steals a live lock (SW-1335).
  // Unique per call: processes in different containers share PIDs and this lock directory.
  const tmp = `${lockPath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${process.pid}\n${os.hostname()}`);
    fs.linkSync(tmp, lockPath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") {
      if (holderIsDead(lockPath)) {
        // Steal a stale lock. ponytail: read-then-unlink has a narrow race
        // against another stealer; both then re-enter tryAcquire and only
        // one wins, which is good enough for a dev CLI.
        try {
          fs.unlinkSync(lockPath);
        } catch {
          /* someone else stole it first */
        }
      }
      return false;
    }
    throw err;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function lockFile(name: string): string {
  const dir = lockDir();
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${name}.lock`);
}

/**
 * Runs *fn* under lock *name* only when the lock is free now, and returns whether it ran. Sync and
 * never waits, for a caller that can't await (the logger's rotation) and whose work is moot while
 * another holder does it. A dead holder's lock is stolen, so the next call runs.
 */
export function tryLockSync(name: string, fn: () => void): boolean {
  const lockPath = lockFile(name);
  if (!tryAcquire(lockPath)) return false;
  try {
    fn();
    return true;
  } finally {
    fs.rmSync(lockPath, { force: true });
  }
}

/**
 * Acquire an exclusive advisory lock named *name* around *fn*.
 *
 * Parameters
 * ----------
 * name
 *     Logical lock name (e.g. `"slots"`, `"caddyfile"`).  Maps to
 *     `~/.werkmeister/locks/<name>.lock`.
 * fn
 *     The critical section. Its return value is passed through. If it
 *     returns a promise, the lock is held until the promise settles.
 * timeout
 *     `undefined` (default) waits forever until the lock is acquired —
 *     identical to historical behavior, safe for all existing callers.
 *     A finite value (seconds) retries until it elapses, then rejects
 *     instead of hanging forever. This lets a caller recover from a
 *     crashed lock holder without requiring manual deletion of the lock
 *     file.
 */
export async function sandboxLock<T>(
  name: string,
  fn: () => T | Promise<T>,
  { timeout }: { timeout?: number } = {},
): Promise<T> {
  const lockPath = lockFile(name);

  const deadline = timeout !== undefined ? performance.now() + timeout * 1000 : null;
  while (!tryAcquire(lockPath)) {
    if (deadline !== null && performance.now() >= deadline) {
      throw new Error(
        `Timed out after ${timeout}s waiting for lock ` +
          `'${name}' (${lockPath}). The previous holder may ` +
          "have crashed without releasing it; if no werkmeister " +
          "process is running, it is safe to delete this " +
          "file and retry.",
      );
    }
    await sleep(_RETRY_INTERVAL * 1000);
  }

  // Keep the mtime fresh while held: another namespace judges this lock by its age (SW-1363).
  const keep = setInterval(() => {
    try {
      const now = new Date();
      fs.utimesSync(lockPath, now, now);
    } catch {
      /* gone: the finally below handles it */
    }
  }, FOREIGN_LOCK_TTL_MS / 3);
  keep.unref();
  try {
    return await fn();
  } finally {
    clearInterval(keep);
    try {
      fs.unlinkSync(lockPath);
    } catch {
      /* already gone */
    }
  }
}
