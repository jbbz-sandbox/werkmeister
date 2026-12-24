export const logger = {
  error: (message: string, fields: Record<string, unknown>) => {
    console.error(message, fields);
  },
};
