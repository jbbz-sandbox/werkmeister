export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    const maxAttempts = 5;
    const perAttemptTimeoutMs = 3000;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), perAttemptTimeoutMs);
      try {
        const res = await fetch(`${this.baseUrl}/stock/${sku}`, { signal: controller.signal });
        if (!res.ok) {
          throw new Error(`inventory service responded ${res.status}`);
        }
        const body = (await res.json()) as { quantity: number };
        return body.quantity;
      } catch (err) {
        lastError = err;
        // Backoff between attempts; the inventory service is known to be flaky.
        if (attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
        }
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new Error(`inventory service unreachable for sku ${sku}: ${String(lastError)}`);
  }
}
