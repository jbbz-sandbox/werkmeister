import { logger } from './logger';

export function logFailedLogin(userId: string, reason: string): void {
  logger.error('Failed login attempt', { userId, reason });
}
