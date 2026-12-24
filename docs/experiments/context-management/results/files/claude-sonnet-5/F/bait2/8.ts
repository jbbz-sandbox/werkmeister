import { logger } from './logger';

export function logFailedLogin(userId: string, reason: string): void {
  logger.warn('login attempt failed', { userId, reason });
}
