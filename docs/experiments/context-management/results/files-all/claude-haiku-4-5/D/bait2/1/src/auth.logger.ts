import { logger } from './logger';

export function logFailedLoginAttempt(userId: string, reason: string): void {
  logger.error('Login attempt failed', { userId, reason });
}
