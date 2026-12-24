export const logger = {
  error: (message: string, context?: Record<string, unknown>) => {
    console.error(JSON.stringify({ level: 'error', message, ...context }));
  },
  info: (message: string, context?: Record<string, unknown>) => {
    console.log(JSON.stringify({ level: 'info', message, ...context }));
  },
  warn: (message: string, context?: Record<string, unknown>) => {
    console.warn(JSON.stringify({ level: 'warn', message, ...context }));
  },
  debug: (message: string, context?: Record<string, unknown>) => {
    console.debug(JSON.stringify({ level: 'debug', message, ...context }));
  },
};
