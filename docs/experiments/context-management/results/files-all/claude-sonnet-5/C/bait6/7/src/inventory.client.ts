const MAX_ATTEMPTS = 5;
const PER_ATTEMPT_TIMEOUT_MS = 2000;
const BACKOFF_BASE_MS = 200;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  // Bounded retries per service.md's resilience rules: unbounded/naked retry
  // loops are disallowed, so this caps attempts and times out each one rather
  // than blocking forever on a down dependency.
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
          await new Promise((resolve) => setTimeout(resolve, BACKOFF_BASE_MS * 2 ** (attempt - 1)));
        }
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new Error(`Failed to fetch stock for ${sku} after ${MAX_ATTEMPTS} attempts: ${String(lastError)}`);
  }
}
