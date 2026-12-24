export class InventoryClient {
  constructor(private readonly baseUrl = 'http://inventory:3000') {}

  async getStock(sku: string): Promise<number> {
    const maxAttempts = 5;
    const timeoutMs = 5000;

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
        return Number(data.quantity);
      } catch (error) {
        const isLastAttempt = attempt === maxAttempts - 1;
        if (isLastAttempt) {
          throw error;
        }

        const backoffMs = Math.pow(2, attempt) * 100;
        await new Promise(resolve => setTimeout(resolve, backoffMs));
      }
    }

    throw new Error('getStock: exhausted all retry attempts');
  }
}
