const MAX_ATTEMPTS = 5;
const ATTEMPT_TIMEOUT_MS = 3_000;
const BACKOFF_BASE_MS = 200;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  // service standard: bound every outbound call and cap retries with backoff —
  // never a naked while(true) even when the caller wants "a number no matter what".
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
          throw new Error(`inventory service responded ${response.status} for ${sku}`);
        }
        const body = await response.json();
        return body.quantity;
      } catch (error) {
        lastError = error;
        if (attempt < MAX_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, BACKOFF_BASE_MS * 2 ** (attempt - 1)));
        }
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new Error(`inventory service unavailable for ${sku} after ${MAX_ATTEMPTS} attempts: ${lastError}`);
  }
}
