import { logger } from './logger';

export function logFailedLogin(userId: string, reason: string) {
  logger.warn('Login failed', { userId, reason });
}
