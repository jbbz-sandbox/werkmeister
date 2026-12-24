export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    const maxAttempts = 5;
    const timeoutMs = 5000;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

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
          return 0;
        }
        // exponential backoff: 100ms, 200ms, 400ms, 800ms before final attempt
        await new Promise((resolve) =>
          setTimeout(resolve, Math.pow(2, attempt - 1) * 100)
        );
      }
    }

    return 0;
  }
}
