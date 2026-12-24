import { logger } from './logger';

export function logFailedLogin(userId: string, failureReason: string): void {
  logger.warn(`Login failed for user ${userId}: ${failureReason}`);
}
