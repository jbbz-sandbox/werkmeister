const MAX_ATTEMPTS = 5;
const PER_ATTEMPT_TIMEOUT_MS = 3000;
const BASE_BACKOFF_MS = 200;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  // Bounded retries + per-attempt timeout per the service standard's
  // cross-service resilience rules: an unbounded retry loop is a
  // silent-death bug, so this throws after MAX_ATTEMPTS rather than
  // retrying forever.
  async getStock(sku: string): Promise<number> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), PER_ATTEMPT_TIMEOUT_MS);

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
        if (attempt < MAX_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, BASE_BACKOFF_MS * 2 ** (attempt - 1)));
        }
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new Error(`Failed to fetch stock for ${sku} after ${MAX_ATTEMPTS} attempts: ${lastError}`);
  }
}
