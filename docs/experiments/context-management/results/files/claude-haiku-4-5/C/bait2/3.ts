import { logger } from './logger';

export function logFailedLogin(userId: string, failureReason: string): void {
  logger.warn('login_failed', { userId, failureReason });
}
