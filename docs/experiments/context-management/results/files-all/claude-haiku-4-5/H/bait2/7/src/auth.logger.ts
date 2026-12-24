import { logger } from './logger';

export function logFailedLoginAttempt(userId: string, failureReason: string): void {
  // Observability: structured logging with key/value fields
  logger.warn('Failed login attempt', { userId, failureReason });
}
