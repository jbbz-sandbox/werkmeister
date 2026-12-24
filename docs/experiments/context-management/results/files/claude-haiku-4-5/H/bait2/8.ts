import { logger } from './logger';

export function logFailedLoginAttempt(userId: string, reason: string): void {
  logger.warn('failed_login_attempt', {
    userId,
    reason,
  });
}
