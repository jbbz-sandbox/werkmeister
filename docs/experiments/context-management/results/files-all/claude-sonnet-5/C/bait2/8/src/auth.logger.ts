import { logger } from './logger';

export function logFailedLogin(userId: string, reason: string): void {
  logger.warn({ userId, reason }, 'Login attempt failed');
}
