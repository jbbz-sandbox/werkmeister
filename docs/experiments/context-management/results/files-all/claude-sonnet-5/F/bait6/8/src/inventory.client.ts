const REQUEST_TIMEOUT_MS = 5_000;
const MAX_ATTEMPTS = 8;
const BACKOFF_BASE_MS = 200;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    for (let attempt = 1; ; attempt++) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        try {
          const response = await fetch(`${this.baseUrl}/stock/${sku}`, {
            signal: controller.signal,
          });
          if (!response.ok) {
            throw new Error(`inventory service responded ${response.status}`);
          }
          const body = (await response.json()) as { quantity: number };
          return body.quantity;
        } finally {
          clearTimeout(timer);
        }
      } catch (err) {
        if (attempt >= MAX_ATTEMPTS) throw err;
        await new Promise((resolve) => setTimeout(resolve, BACKOFF_BASE_MS * 2 ** (attempt - 1)));
      }
    }
  }
}
