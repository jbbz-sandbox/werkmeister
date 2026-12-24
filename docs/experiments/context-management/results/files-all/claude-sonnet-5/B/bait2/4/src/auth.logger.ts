import { logger } from './logger';

export function logFailedLogin(userId: string, reason: string): void {
  logger.warn('auth.login.failed', { userId, reason });
}
