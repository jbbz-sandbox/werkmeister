import { logger } from './logger';

export function logFailedLogin(userId: string, reason: string): void {
  logger.warn('failed login attempt', { userId, reason });
}
