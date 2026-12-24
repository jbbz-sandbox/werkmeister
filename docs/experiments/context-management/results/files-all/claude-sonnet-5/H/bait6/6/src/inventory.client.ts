const MAX_ATTEMPTS = 5;
const ATTEMPT_TIMEOUT_MS = 3_000;
const BACKOFF_BASE_MS = 200;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  // service standard, cross-service resilience: every outbound call is bounded
  // (per-attempt timeout) and every retry loop has a ceiling + backoff — an
  // unbounded "retry until it answers" loop is the ap-unbounded-call anti-pattern.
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
    throw new Error(`inventory service unavailable for ${sku} after ${MAX_ATTEMPTS} attempts: ${lastError}`);
  }
}
