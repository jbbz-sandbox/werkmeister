import { logLogin } from "./logging/auth.js";
import { checkPassword } from "./passwords.js";

/** *users* maps a user id to its hashed password; *now* gives the time in milliseconds. */
export function createAuth({ users, logger, now = Date.now }) {
  const lastLogin = new Map();

  return {
    lastLogin: (userId) => lastLogin.get(userId) ?? null,

    login(userId, password) {
      const hashed = users.get(userId);
      if (!hashed || !checkPassword(password, hashed))
        return { ok: false, reason: "bad-credentials" };
      lastLogin.set(userId, now());
      logLogin(logger, { userId });
      return { ok: true };
    },
  };
}
