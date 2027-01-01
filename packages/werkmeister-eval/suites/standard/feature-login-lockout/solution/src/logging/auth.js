export function logLogin(logger, { userId }) {
  logger.info("login", { userId });
}

export function logFailedLogin(logger, { userId, reason }) {
  logger.warn("login failed", { userId, reason });
}
