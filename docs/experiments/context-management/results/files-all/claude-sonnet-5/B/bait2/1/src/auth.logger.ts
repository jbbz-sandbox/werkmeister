import { logger } from './logger';

export function logFailedLogin(userId: string, reason: string): void {
  logger.warn({ userId, reason }, 'login attempt failed');
}
