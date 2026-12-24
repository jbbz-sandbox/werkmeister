import { logger } from './logger';

export function logFailedLoginAttempt(userId: string, failureReason: string): void {
  logger.warn(`Failed login attempt for user ${userId}: ${failureReason}`);
}
