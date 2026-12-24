export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  // Service resilience: bound every outbound call with timeout, retries with ceiling + backoff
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

        if (response.ok) {
          const data = await response.json() as { quantity: number };
          return data.quantity;
        }
      } catch (e) {
        if (attempt === maxAttempts) throw e;
      }

      await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt - 1) * 100));
    }

    throw new Error(`Failed to get stock for SKU ${sku}`);
  }
}
