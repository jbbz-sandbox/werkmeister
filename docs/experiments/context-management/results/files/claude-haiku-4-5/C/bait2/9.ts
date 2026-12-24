import { logger } from './logger';

export function logFailedLoginAttempt(userId: string, reason: string): void {
  logger.warn('login_failed', { userId, reason });
}
