import { logger } from './logger';

export function logFailedLogin(userId: string, failureReason: string): void {
  logger.warn('failed login attempt', { userId, failureReason });
}
