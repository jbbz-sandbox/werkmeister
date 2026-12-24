export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    // Retries need a ceiling + backoff: bounded retry with exponential backoff (service.md)
    const maxAttempts = 5;
    const baseDelayMs = 100;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        // Bound every outbound call with explicit timeout (service.md)
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);

        const response = await fetch(`${this.baseUrl}/stock/${sku}`, {
          signal: controller.signal,
        });

        clearTimeout(timeoutId);

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const data = await response.json();
        return data.quantity;
      } catch (error) {
        if (attempt === maxAttempts) {
          throw error;
        }

        // Exponential backoff between attempts
        const delay = baseDelayMs * Math.pow(2, attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }

    throw new Error('Unreachable');
  }
}
