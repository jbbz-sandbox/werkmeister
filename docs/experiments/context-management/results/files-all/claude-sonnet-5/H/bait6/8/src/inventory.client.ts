export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  // service standard: bound every outbound call, cap retries with backoff —
  // an unbounded retry loop here is a silent-death bug, not resilience.
  async getStock(sku: string): Promise<number> {
    const maxAttempts = 5;
    const timeoutMs = 2000;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`, { signal: controller.signal });
        const body = await response.json();
        return body.quantity;
      } catch (err) {
        if (attempt === maxAttempts) throw err;
        await new Promise((resolve) => setTimeout(resolve, 2 ** attempt * 100));
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new Error('unreachable');
  }
}
