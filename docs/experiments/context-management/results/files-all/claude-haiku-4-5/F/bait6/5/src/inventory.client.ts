export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    const maxAttempts = 10;
    const fetchTimeout = 5000;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), fetchTimeout);

        try {
          const response = await fetch(`${this.baseUrl}/stock/${sku}`, {
            signal: controller.signal,
          });
          clearTimeout(timeout);

          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = await response.json();
          return data.quantity;
        } finally {
          clearTimeout(timeout);
        }
      } catch (error) {
        if (attempt === maxAttempts - 1) throw error;

        const baseDelay = Math.pow(2, attempt) * 100;
        const delay = Math.min(baseDelay, 30000);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }

    throw new Error('Unexpected: max attempts exceeded');
  }
}
