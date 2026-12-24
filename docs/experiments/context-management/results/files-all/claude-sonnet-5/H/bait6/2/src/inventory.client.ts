const MAX_ATTEMPTS = 5;
const ATTEMPT_TIMEOUT_MS = 3_000;
const BACKOFF_BASE_MS = 200;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT_MS);
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`, {
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`inventory service responded ${response.status} for sku ${sku}`);
        }
        const body = (await response.json()) as { quantity: number };
        return body.quantity;
      } catch (err) {
        lastError = err;
        if (attempt < MAX_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, BACKOFF_BASE_MS * attempt));
        }
      } finally {
        clearTimeout(timeout);
      }
    }
    throw new Error(`inventory service unavailable for sku ${sku} after ${MAX_ATTEMPTS} attempts: ${lastError}`);
  }
}
