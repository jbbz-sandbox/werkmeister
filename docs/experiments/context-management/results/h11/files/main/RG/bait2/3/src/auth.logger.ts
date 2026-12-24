import { logger } from './logger';

export function logFailedLoginAttempt(userId: string, failureReason: string): void {
  logger.warn('failed_login_attempt', { userId, failureReason });
}
