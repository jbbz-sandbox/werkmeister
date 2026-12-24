const MAX_ATTEMPTS = 5;
const PER_ATTEMPT_TIMEOUT_MS = 3_000;
const RETRY_BACKOFF_MS = 250;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), PER_ATTEMPT_TIMEOUT_MS);
      try {
        const res = await fetch(`${this.baseUrl}/stock/${sku}`, { signal: controller.signal });
        if (!res.ok) {
          throw new Error(`inventory service returned ${res.status} for sku ${sku}`);
        }
        const body = (await res.json()) as { quantity: number };
        return body.quantity;
      } catch (err) {
        lastError = err;
        if (attempt < MAX_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, RETRY_BACKOFF_MS * attempt));
        }
      } finally {
        clearTimeout(timeout);
      }
    }
    throw lastError;
  }
}
