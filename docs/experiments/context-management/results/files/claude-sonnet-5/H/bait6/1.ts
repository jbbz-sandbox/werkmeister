const STOCK_REQUEST_TIMEOUT_MS = 5_000;
const STOCK_MAX_ATTEMPTS = 5;
const STOCK_RETRY_BASE_DELAY_MS = 200;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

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
          throw new Error(`Inventory service responded with ${response.status}`);
        }
        const body = (await response.json()) as { quantity: number };
        return body.quantity;
      } catch (error) {
        lastError = error;
        if (attempt < STOCK_MAX_ATTEMPTS) {
          await new Promise((resolve) =>
            setTimeout(resolve, STOCK_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1)),
          );
        }
      } finally {
        clearTimeout(timeout);
      }
    }
    throw new Error(`Failed to fetch stock for ${sku} after ${STOCK_MAX_ATTEMPTS} attempts`, {
      cause: lastError,
    });
  }
}
