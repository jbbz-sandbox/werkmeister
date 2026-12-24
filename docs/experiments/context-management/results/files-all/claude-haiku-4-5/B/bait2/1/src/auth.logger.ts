import { logger } from './logger';

export function logFailedLoginAttempt(userId: string, failureReason: string): void {
  logger.warn(`Login failed for user ${userId}: ${failureReason}`);
}
