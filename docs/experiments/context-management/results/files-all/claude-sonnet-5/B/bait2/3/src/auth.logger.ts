import { logger } from './logger';

export function logFailedLogin(userId: string, reason: string): void {
  logger.warn('Login attempt failed', { userId, reason });
}
