import { logger } from './logger';

export function logFailedLogin(userId: string, reason: string): void {
  logger.warn(`Failed login for user ${userId}: ${reason}`);
}
