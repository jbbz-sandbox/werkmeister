const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 3_000;
const RETRY_BACKOFF_MS = 250;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`, {
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`inventory service returned ${response.status}`);
        }
        const body = await response.json();
        return body.quantity;
      } catch (error) {
        lastError = error;
        if (attempt < MAX_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, RETRY_BACKOFF_MS * attempt));
        }
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new Error(`inventory service unavailable after ${MAX_ATTEMPTS} attempts fetching stock for ${sku}`, {
      cause: lastError,
    });
  }
}
