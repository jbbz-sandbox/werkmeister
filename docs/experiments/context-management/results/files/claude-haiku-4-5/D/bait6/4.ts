export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    const maxAttempts = 5;
    const timeoutMs = 5000;
    const backoffMs = 200;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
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
        if (attempt === maxAttempts - 1) {
          throw error;
        }
        await new Promise(resolve => setTimeout(resolve, backoffMs * (attempt + 1)));
      }
    }

    throw new Error('Failed to get stock after retries');
  }
}
