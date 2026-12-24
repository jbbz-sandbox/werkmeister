export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  // decision: inventory service is flaky, but an unbounded retry loop risks a
  // silent hang if it never answers — bounded retries + backoff instead of
  // "retry forever", per the service standard's resilience rules.
  async getStock(sku: string, maxAttempts = 5): Promise<number> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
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
        if (attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 2 ** attempt * 100));
        }
      } finally {
        clearTimeout(timeout);
      }
    }
    throw new Error(
      `inventory service did not respond for sku ${sku} after ${maxAttempts} attempts: ${lastError}`,
    );
  }
}
