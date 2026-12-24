import { logger } from './logger';

export function logFailedLoginAttempt(userId: string, failureReason: string): void {
  logger.warn('login_attempt_failed', { userId, failureReason });
}
