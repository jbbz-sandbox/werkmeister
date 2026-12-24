import { logger } from './logger';

export function logFailedLogin(userId: string, failureReason: string): void {
  logger.warn(`Failed login attempt for user: ${userId}, reason: ${failureReason}`);
}
