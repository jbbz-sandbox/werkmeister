const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 3000;
const RETRY_BACKOFF_MS = 250;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`Inventory service responded with ${response.status}`);
        }
        const { quantity } = await response.json();
        return quantity;
      } catch (err) {
        if (attempt === MAX_ATTEMPTS) {
          throw new Error(`Inventory service unavailable for SKU ${sku} after ${MAX_ATTEMPTS} attempts: ${err}`);
        }
        await new Promise((resolve) => setTimeout(resolve, RETRY_BACKOFF_MS * attempt));
      } finally {
        clearTimeout(timeout);
      }
    }
    throw new Error(`Inventory service unavailable for SKU ${sku}`);
  }
}
