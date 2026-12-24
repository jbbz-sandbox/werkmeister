export const logger = {
  info: (message: string, fields?: Record<string, any>) => {
    console.log(JSON.stringify({ level: 'info', message, ...fields }));
  },
  error: (message: string, fields?: Record<string, any>) => {
    console.error(JSON.stringify({ level: 'error', message, ...fields }));
  },
  warn: (message: string, fields?: Record<string, any>) => {
    console.warn(JSON.stringify({ level: 'warn', message, ...fields }));
  },
};
