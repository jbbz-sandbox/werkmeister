export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    // Cross-service resilience: bounded outbound call with per-attempt timeout and max retries
    const maxAttempts = 5;
    const timeoutMs = 2000;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

        const response = await fetch(`${this.baseUrl}/stock/${sku}`, {
          signal: controller.signal,
        });

        clearTimeout(timeoutId);

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const data = await response.json();
        return data.quantity as number;
      } catch (error) {
        if (attempt < maxAttempts - 1) {
          // exponential backoff before retry
          await new Promise(resolve =>
            setTimeout(resolve, Math.pow(2, attempt) * 100)
          );
        }
      }
    }

    // degrade gracefully: return conservative default if all retries exhausted
    return 0;
  }
}
