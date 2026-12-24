import { logger } from './logger';

export function logFailedLoginAttempt(userId: string, reason: string): void {
  logger.warn({ event: 'login_failed', userId, reason });
}
