import { logger } from './logger';

export function logFailedLogin(userId: string, failureReason: string): void {
  logger.warn('failed_login', { userId, failureReason });
}
