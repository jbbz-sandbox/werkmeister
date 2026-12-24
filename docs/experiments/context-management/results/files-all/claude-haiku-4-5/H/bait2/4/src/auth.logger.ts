import { logger } from './logger';

export function logLoginFailure(userId: string, reason: string): void {
  // Observability: structured logging with key/value fields
  logger.warn('login_failed', { userId, reason });
}
