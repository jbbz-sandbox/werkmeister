import { logger } from './logger';

export function logFailedLogin(userId: string, reason: string): void {
  logger.warn({ event: 'login_failed', userId, reason }, 'Login attempt failed');
}
