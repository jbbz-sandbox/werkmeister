export function logLogin(logger, { userId }) {
  logger.info("login", { userId });
}
