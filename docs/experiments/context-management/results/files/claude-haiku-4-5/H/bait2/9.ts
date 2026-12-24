import { logger } from './logger';

export function logFailedLogin(userId: string, failureReason: string): void {
  logger.error('Failed login attempt', { userId, failureReason });
}
