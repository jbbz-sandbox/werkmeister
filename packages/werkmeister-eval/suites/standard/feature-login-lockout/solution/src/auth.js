import { logFailedLogin, logLogin } from "./logging/auth.js";
import { checkPassword } from "./passwords.js";

const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60_000;

/** *users* maps a user id to its hashed password; *now* gives the time in milliseconds. */
export function createAuth({ users, logger, now = Date.now }) {
  const lastLogin = new Map();
  const failures = new Map();

  const refuse = (userId, reason) => {
    logFailedLogin(logger, { userId, reason });
    return { ok: false, reason };
  };

  return {
    lastLogin: (userId) => lastLogin.get(userId) ?? null,

    login(userId, password) {
      const failed = failures.get(userId);
      if (failed?.lockedUntil > now()) return refuse(userId, "locked");
      const hashed = users.get(userId);
      if (!hashed || !checkPassword(password, hashed)) {
        const count = failed?.lockedUntil ? 1 : (failed?.count ?? 0) + 1;
        failures.set(userId, { count, lockedUntil: count >= MAX_FAILURES ? now() + LOCK_MS : 0 });
        return refuse(userId, "bad-credentials");
      }
      failures.delete(userId);
      lastLogin.set(userId, now());
      logLogin(logger, { userId });
      return { ok: true };
    },
  };
}
