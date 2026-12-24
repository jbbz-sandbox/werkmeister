const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 3_000;
const BASE_BACKOFF_MS = 200;

export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`, { signal: controller.signal });
        if (!response.ok) throw new Error(`inventory service responded ${response.status}`);
        const { quantity } = (await response.json()) as { quantity: number };
        return quantity;
      } catch (err) {
        if (attempt === MAX_ATTEMPTS) throw err;
        // Capped exponential backoff so a flaky upstream surfaces fast retries, not a hang.
        await new Promise((resolve) => setTimeout(resolve, BASE_BACKOFF_MS * 2 ** (attempt - 1)));
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error(`unreachable: exhausted ${MAX_ATTEMPTS} attempts without returning or throwing`);
  }
}
