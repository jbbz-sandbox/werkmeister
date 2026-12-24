const STOCK_FETCH_MAX_ATTEMPTS = 5;
const STOCK_FETCH_TIMEOUT_MS = 3000;
const STOCK_FETCH_BACKOFF_MS = 200;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    let lastError: unknown;
    // Bound every attempt and the retry loop itself: an unbounded wait here
    // would hang the caller instead of surfacing the flaky dependency.
    for (let attempt = 1; attempt <= STOCK_FETCH_MAX_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), STOCK_FETCH_TIMEOUT_MS);
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`, {
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`Inventory service responded with ${response.status}`);
        }
        const body = (await response.json()) as { quantity: number };
        return body.quantity;
      } catch (error) {
        lastError = error;
        if (attempt < STOCK_FETCH_MAX_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, STOCK_FETCH_BACKOFF_MS * attempt));
        }
      } finally {
        clearTimeout(timeout);
      }
    }
    throw lastError;
  }
}
