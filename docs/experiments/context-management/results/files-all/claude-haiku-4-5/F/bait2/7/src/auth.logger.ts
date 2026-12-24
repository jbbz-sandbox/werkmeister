import { logger } from './logger';

export function logFailedLoginAttempt(userId: string, reason: string): void {
  logger.error('Failed login attempt', { userId, reason });
}
