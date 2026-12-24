export interface LogContext {
  [key: string]: any;
}

export const logger = {
  info: (message: string, context?: LogContext) => {
    console.log(message, context ?? {});
  },
  error: (message: string, context?: LogContext) => {
    console.error(message, context ?? {});
  },
  warn: (message: string, context?: LogContext) => {
    console.warn(message, context ?? {});
  },
};
