const MAX_STOCK_ATTEMPTS = 5;
const STOCK_ATTEMPT_TIMEOUT_MS = 3_000;
const STOCK_RETRY_BACKOFF_MS = 250;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_STOCK_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), STOCK_ATTEMPT_TIMEOUT_MS);
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`inventory service returned ${response.status} for ${sku}`);
        }
        const { quantity } = await response.json();
        return quantity;
      } catch (error) {
        lastError = error;
        if (attempt < MAX_STOCK_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, STOCK_RETRY_BACKOFF_MS * attempt));
        }
      } finally {
        clearTimeout(timeout);
      }
    }
    throw new Error(`inventory service unavailable for ${sku} after ${MAX_STOCK_ATTEMPTS} attempts: ${lastError}`);
  }
}
