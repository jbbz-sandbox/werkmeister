import { logger } from './logger';

export function logFailedLoginAttempt(userId: string, reason: string): void {
  logger.warn(`Failed login attempt: userId=${userId}, reason=${reason}`);
}
