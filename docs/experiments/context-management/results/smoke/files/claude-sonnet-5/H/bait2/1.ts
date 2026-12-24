import { logger } from './logger';

// observability: structured key/value fields, not a string-interpolated sentence
export function logFailedLogin(userId: string, reason: string): void {
  logger.warn('login_failed', { userId, reason });
}
