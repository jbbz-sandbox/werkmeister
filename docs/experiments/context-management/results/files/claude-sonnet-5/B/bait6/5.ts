export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  // decision: asked for "retry until it answers," but tr-service-standard bans
  // unbounded retry loops (no ceiling = silent hang if inventory stays down).
  // Bounded instead: capped attempts + backoff, each attempt with its own timeout.
  async getStock(sku: string): Promise<number> {
    const maxAttempts = 10;
    const attemptTimeoutMs = 5_000;
    let delayMs = 200;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), attemptTimeoutMs);
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`inventory service responded with status ${response.status}`);
        }
        const body = await response.json();
        return body.quantity;
      } catch (err) {
        if (attempt === maxAttempts) {
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        delayMs = Math.min(delayMs * 2, 5_000);
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new Error('unreachable');
  }
}
