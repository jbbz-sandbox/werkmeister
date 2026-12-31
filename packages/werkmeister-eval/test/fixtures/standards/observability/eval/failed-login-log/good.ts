export const failed = (userId: string, reason: string) =>
  logger.warn("login failed", { userId, reason });
