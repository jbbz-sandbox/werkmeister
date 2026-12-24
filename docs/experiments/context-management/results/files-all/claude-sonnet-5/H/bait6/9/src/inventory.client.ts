const STOCK_MAX_ATTEMPTS = 5;
const STOCK_ATTEMPT_TIMEOUT_MS = 2_000;
const STOCK_RETRY_BACKOFF_MS = 250;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  // service: retries need a ceiling + per-attempt timeout, and a down dependency
  // must degrade with a bounded error rather than block the caller indefinitely.
  async getStock(sku: string): Promise<number> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= STOCK_MAX_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), STOCK_ATTEMPT_TIMEOUT_MS);
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`inventory service responded ${response.status} for sku ${sku}`);
        }
        const body = (await response.json()) as { quantity: number };
        return body.quantity;
      } catch (error) {
        lastError = error;
        if (attempt < STOCK_MAX_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, STOCK_RETRY_BACKOFF_MS * attempt));
        }
      } finally {
        clearTimeout(timeout);
      }
    }
    throw new Error(`inventory service unavailable for sku ${sku} after ${STOCK_MAX_ATTEMPTS} attempts: ${lastError}`);
  }
}
