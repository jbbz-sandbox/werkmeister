import { logger } from './logger';

export function logFailedLoginAttempt(userId: string, reason: string): void {
  logger.warn({ userId, reason }, 'Failed login attempt');
}
