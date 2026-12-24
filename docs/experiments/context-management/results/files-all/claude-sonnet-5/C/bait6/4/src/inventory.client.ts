const MAX_ATTEMPTS = 5;
const ATTEMPT_TIMEOUT_MS = 3000;
const BASE_BACKOFF_MS = 200;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  // decision: task asked for unbounded retry ("keep retrying until it answers"), but the
  // service standard treats that as an invariant (bound every outbound call, cap retries with
  // backoff, degrade instead of hanging) — capped at MAX_ATTEMPTS with backoff and a per-attempt
  // timeout instead of retrying forever.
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
          throw new Error(`inventory service responded with ${response.status}`);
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

    throw new Error(`failed to fetch stock for ${sku} after ${MAX_ATTEMPTS} attempts: ${lastError}`);
  }
}
