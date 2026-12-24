import { logger } from './logger';

// Observability standard: structured logging with key/value fields
export function logFailedLoginAttempt(userId: string, failureReason: string): void {
  logger.error('Failed login attempt', { userId, failureReason });
}
