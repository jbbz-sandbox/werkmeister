export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  // decision: task asked for unbounded retry-until-success, but the service
  // standard's cross-service resilience rules are an invariant (bounded
  // retries + per-attempt timeout; degrade instead of hanging), so this caps
  // attempts/backoff and throws after exhausting them rather than retrying forever.
  async getStock(sku: string): Promise<number> {
    const maxAttempts = 5;
    const perAttemptTimeoutMs = 2000;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), perAttemptTimeoutMs);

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
        if (attempt < maxAttempts) {
          const backoffMs = 100 * 2 ** (attempt - 1);
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
        }
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new Error(
      `Failed to fetch stock for sku "${sku}" after ${maxAttempts} attempts: ${lastError}`,
    );
  }
}
