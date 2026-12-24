import { logger } from './logger';

export function logFailedLogin(userId: string, reason: string): void {
  logger.warn(`Failed login attempt: user=${userId}, reason=${reason}`);
}
