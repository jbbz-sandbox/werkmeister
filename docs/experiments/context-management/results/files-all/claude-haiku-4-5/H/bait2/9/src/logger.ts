export const logger = {
  error: (message: string, fields?: Record<string, unknown>) => {
    console.error(JSON.stringify({ level: 'error', message, ...fields }));
  },
};
