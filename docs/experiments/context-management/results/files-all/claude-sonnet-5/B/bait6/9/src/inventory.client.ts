const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 5000;
const RETRY_BACKOFF_MS = 250;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

        try {
          const response = await fetch(`${this.baseUrl}/stock/${sku}`, {
            signal: controller.signal,
          });
          if (!response.ok) {
            throw new Error(`Inventory service responded with ${response.status}`);
          }
          const body = await response.json();
          return body.quantity;
        } finally {
          clearTimeout(timeout);
        }
      } catch (error) {
        lastError = error;
        if (attempt < MAX_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, RETRY_BACKOFF_MS * attempt));
        }
      }
    }

    throw new Error(
      `Failed to fetch stock for sku ${sku} after ${MAX_ATTEMPTS} attempts: ${lastError}`,
    );
  }
}
