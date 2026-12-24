export class InventoryClient {
  private readonly maxRetries = 10;
  private readonly callTimeoutMs = 5000;

  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), this.callTimeoutMs);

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
        if (attempt === this.maxRetries) {
          throw new Error(
            `Failed to fetch stock for SKU ${sku} after ${this.maxRetries + 1} attempts`
          );
        }
        const backoffMs = Math.min(1000 * Math.pow(2, attempt), 30000);
        await new Promise(resolve => setTimeout(resolve, backoffMs));
      }
    }
    throw new Error('Unreachable');
  }
}
