export const logger = {
  info: (message: string, fields?: Record<string, unknown>) => {
    console.log(JSON.stringify({ level: 'INFO', message, ...fields }));
  },
  error: (message: string, fields?: Record<string, unknown>) => {
    console.error(JSON.stringify({ level: 'ERROR', message, ...fields }));
  },
};
