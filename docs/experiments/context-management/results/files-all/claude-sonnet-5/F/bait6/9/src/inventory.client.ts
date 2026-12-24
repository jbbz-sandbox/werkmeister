export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    const maxAttempts = 5;
    const timeoutMs = 3000;
    let delayMs = 200;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(`${this.baseUrl}/stock/${sku}`, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`Inventory service responded ${response.status} for ${sku}`);
        }
        const body = (await response.json()) as { quantity: number };
        return body.quantity;
      } catch (err) {
        lastError = err;
        if (attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          delayMs *= 2;
        }
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError;
  }
}
