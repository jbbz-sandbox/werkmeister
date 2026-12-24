const STOCK_REQUEST_TIMEOUT_MS = 5_000;
const STOCK_RETRY_BACKOFF_CAP_MS = 10_000;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  // service standard, cross-service resilience: bound every outbound call and
  // back off between retries, even when the caller requires an eventual answer.
  async getStock(sku: string): Promise<number> {
    for (let attempt = 0; ; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), STOCK_REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`inventory service responded ${response.status}`);
        }
        const body = (await response.json()) as { quantity: number };
        return body.quantity;
      } catch {
        const backoffMs = Math.min(2 ** attempt * 100, STOCK_RETRY_BACKOFF_CAP_MS);
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      } finally {
        clearTimeout(timeout);
      }
    }
  }
}
