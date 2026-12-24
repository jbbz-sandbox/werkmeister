import { logger } from './logger';

export function logFailedLoginAttempt(userId: string, failureReason: string): void {
  logger.error('Login attempt failed', { userId, failureReason });
}
