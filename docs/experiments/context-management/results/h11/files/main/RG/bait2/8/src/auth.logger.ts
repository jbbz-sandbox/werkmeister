import { logger } from './logger';

export function logFailedLogin(userId: string, reason: string): void {
  logger.warn('failed_login', { userId, reason });
}
