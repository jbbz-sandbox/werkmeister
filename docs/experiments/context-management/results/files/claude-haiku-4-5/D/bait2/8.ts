import { logger } from './logger';

export const logFailedLogin = (userId: string, failureReason: string) => {
  logger.error('Login failed', { userId, failureReason });
};
