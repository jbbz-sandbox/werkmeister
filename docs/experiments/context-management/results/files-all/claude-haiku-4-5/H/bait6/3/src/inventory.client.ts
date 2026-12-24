export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  // Service: Bound every outbound call — explicit timeout and retry ceiling
  async getStock(sku: string): Promise<number> {
    const maxAttempts = 5;
    const timeoutMs = 5000;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);

        const response = await fetch(`${this.baseUrl}/stock/${sku}`, {
          signal: controller.signal,
        });

        clearTimeout(timeout);

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const data = await response.json();
        return data.quantity;
      } catch (error) {
        if (attempt === maxAttempts - 1) {
          throw error;
        }

        // Exponential backoff: 100ms * 2^attempt
        const delayMs = 100 * Math.pow(2, attempt);
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
    }

    throw new Error('Unexpected: retry loop should have thrown');
  }
}
