const STOCK_REQUEST_TIMEOUT_MS = 5000;
const STOCK_MAX_ATTEMPTS = 8;
const STOCK_RETRY_BASE_DELAY_MS = 200;
const STOCK_RETRY_MAX_DELAY_MS = 5000;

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
          const delay = Math.min(STOCK_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1), STOCK_RETRY_MAX_DELAY_MS);
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new Error(`Failed to fetch stock for ${sku} after ${STOCK_MAX_ATTEMPTS} attempts: ${lastError}`);
  }
}
