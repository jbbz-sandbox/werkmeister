const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 2000;
const BACKOFF_BASE_MS = 100;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const res = await fetch(`${this.baseUrl}/stock/${sku}`, { signal: controller.signal });
        if (!res.ok) {
          throw new Error(`inventory service responded with ${res.status}`);
        }
        const { quantity } = await res.json();
        return quantity;
      } catch (err) {
        if (attempt === MAX_ATTEMPTS) {
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, BACKOFF_BASE_MS * 2 ** (attempt - 1)));
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error('unreachable');
  }
}
