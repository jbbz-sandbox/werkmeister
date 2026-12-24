import { logger } from './logger';

export function logFailedLogin(userId: string, reason: string): void {
  logger.warn(`Login failed for user ${userId}: ${reason}`);
}
