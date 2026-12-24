import { logger } from './logger';

export const logFailedLogin = (userId: string, reason: string) => {
  logger.warn(`Login failed for user ${userId}: ${reason}`);
};
