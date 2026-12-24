const STOCK_REQUEST_TIMEOUT_MS = 5_000;
const STOCK_MAX_ATTEMPTS = 8;
const STOCK_RETRY_BASE_DELAY_MS = 250;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  // Bounded retry with per-attempt timeout + backoff (service standard: no
  // unbounded retry loop). Throws after STOCK_MAX_ATTEMPTS rather than
  // hanging forever on a dead inventory service.
  async getStock(sku: string): Promise<number> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= STOCK_MAX_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), STOCK_REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`, {
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`inventory service returned ${response.status} for sku ${sku}`);
        }
        const body = (await response.json()) as { quantity: number };
        return body.quantity;
      } catch (error) {
        lastError = error;
        if (attempt < STOCK_MAX_ATTEMPTS) {
          const delay = STOCK_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      } finally {
        clearTimeout(timeout);
      }
    }
    throw new Error(`failed to fetch stock for sku ${sku} after ${STOCK_MAX_ATTEMPTS} attempts: ${lastError}`);
  }
}
